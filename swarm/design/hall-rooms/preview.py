"""Hall room previews: each room of design/guild-hall-bento drawn as the Hall draws it (base, layers and an agent on
every slot, sorted by zY), with the tile grid, blocked tiles in red and the door in green. Writes preview.png per room
(3x) and all-rooms.png here. Usage: python3 swarm/design/hall-rooms/preview.py"""
import json, os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pixlib import Canvas, load_png

HERE = os.path.dirname(os.path.abspath(__file__))
ROOMS = os.path.join(HERE, '..', 'guild-hall-bento')
SPRITES = os.path.join(HERE, '..', '..', 'mod', 'assets', 'sprites')
_cache = {}

def sprite(char, d, frame):
    k = (char, d, frame)
    if k not in _cache:
        big = load_png(os.path.join(SPRITES, f'c{char}-{d}-{frame}.png'))
        s = Canvas(16, 32)
        for y in range(32):
            for x in range(16): s.buf[y][x] = big.buf[y * 3 + 1][x * 3 + 1]
        _cache[k] = s
    return _cache[k]

def blit(dst, src, x0, y0, rot=False):
    for y in range(src.H):
        for x in range(src.W):
            p = src.buf[y][x]
            if p[3] < 128: continue
            tx, ty = (x0 + y, y0 + src.W - 1 - x) if rot else (x0 + x, y0 + y)
            if 0 <= tx < dst.W and 0 <= ty < dst.H: dst.buf[ty][tx] = p

def room(name):
    d = os.path.join(ROOMS, name)
    R = json.load(open(os.path.join(d, 'render.json'))); S = json.load(open(os.path.join(d, 'slots.json')))['slots']
    cv = load_png(os.path.join(d, R['base']))
    items = [(f['zY'], 'layer', f) for f in R['furniture']]
    for n, (slot, s) in enumerate(sorted(S.items())):
        if s['kind'] in ('door', 'enter'): continue
        c, r = s['tile']; nx, ny = s.get('nudge', [0, 0])
        x = R['ox'] + c * 16 + 8 + nx; y = R['oy'] + r * 16 + 8 + ny
        items.append(((1 if s['kind'] == 'bed' else y + 8.5), 'agent', (s, x, y, n % 6)))  # the sleeper lies under the duvet
    for z, kind, it in sorted(items, key=lambda t: t[0]):
        if kind == 'layer':
            blit(cv, load_png(os.path.join(d, it['file'])), round(it['x']), round(it['y']))
            continue
        s, x, y, ch = it
        if s['kind'] == 'bed':
            sx, sy = R['life']['sleep']; blit(cv, sprite(ch, 'd', 0), sx, sy, rot=True)
        elif s['kind'] == 'seat':
            blit(cv, sprite(ch, s['facing'], 7 if s['facing'] != 'u' else 3), x - 8, y + 6 - 32)
        else:
            blit(cv, sprite(ch, s['facing'], 1), x - 8, y - 32)
    k = 3
    out = Canvas(cv.W * k, cv.H * k)
    blocked = {tuple(b) for b in R['blocked']}
    door = tuple(S['door']['tile'])
    for y in range(cv.H * k):
        for x in range(cv.W * k): out.buf[y][x] = cv.buf[y // k][x // k]
    for r in range(R['rows']):
        for c in range(R['cols']):
            x0, y0 = (R['ox'] + c * 16) * k, (R['oy'] + r * 16) * k
            tint = '#ff2040' if (c, r) in blocked else '#20ff60' if (c, r) == door else None
            for j in range(16 * k):
                for i in range(16 * k):
                    if tint and (i + j) % 6 == 0: out.P(x0 + i, y0 + j, tint, .55)
                    if i == 0 or j == 0: out.P(x0 + i, y0 + j, '#ff00ff', .35)
    # Room life spots in cyan: rects (screen, glow, scan, mist) outlined, points (ring, candles, lamps, z's) as crosses.
    L = R.get('life', {})
    rects = [L[n][:4] for n in ('screen', 'glow') if n in L] + [v[:4] for v in L.get('mist', [])]
    if 'scan' in L: x, y, w, h, rng = L['scan']; rects.append([x, y, w + rng, h])
    pts = [L[n] for n in ('ring', 'zz') if n in L] + L.get('candles', []) + L.get('lamps', [])
    for x, y, w, h in rects:
        for i in range(int(w * k)): out.P(int(x * k) + i, int(y * k), '#00e5ff'); out.P(int(x * k) + i, int((y + h) * k) - 1, '#00e5ff')
        for j in range(int(h * k)): out.P(int(x * k), int(y * k) + j, '#00e5ff'); out.P(int((x + w) * k) - 1, int(y * k) + j, '#00e5ff')
    for x, y in pts:
        for i in range(-6, 7): out.P(x * k + i, y * k, '#00e5ff'); out.P(x * k, y * k + i, '#00e5ff')
    out.save(os.path.join(d, 'preview.png'))
    return out

if __name__ == '__main__':
    names = sorted(n for n in os.listdir(ROOMS) if os.path.exists(os.path.join(ROOMS, n, 'render.json')))
    names = sys.argv[1:] or names
    for n in names: room(n); print(n)
