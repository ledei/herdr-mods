"""One small gothic citadel per side quest, 24 x 32, for the orchestrator's map. Roofs, lights, gate and sign all say the state.
Usage: python3 orchestrator-castles.py <hall-rooms dir with pixlib.py> [preview.png]"""
import os, sys
sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])
from pixlib import *
HERE = os.path.dirname(os.path.abspath(__file__)); INK = '#120a10'
STONE = ('#3f3b47', '#5f5a69', '#86808e', '#aaa4ad', '#d8d2d6'); DARK = ('#1b1920', '#2a2831', '#383541', '#484450', '#5e5a68')

def tower(c, x, y, w, y1, s):                                             # a round shaft: light left, dark right, worn blocks
    c.rect(x - 1, y, w + 2, y1 - y + 1, INK)
    for i in range(w):
        v = i / (w - 1); c.vl(x + i, y, y1 - y, s[4 if i == 0 else 3 if v < .4 else 2 if v < .7 else 1])
    for j in range(y + 2, y1 - 1, 3):
        for i in range((j // 3) % 2, w, 3): c.P(x + i, j, s[1], .55)
    c.hl(x, y, w, '#000000', .45); c.hl(x, y + 1, w, '#000000', .2)        # shade under the roof
    c.hl(x, y1 - 1, w, '#000000', .35)
def spire(c, cx, y, h, w, r):                                             # a pointed roof with slates, r = darkest to lightest
    for k in range(h):
        half = round(w * k / (h - 1)); c.hl(cx - half - 1, y + k, 2 * half + 3, INK)
        for i in range(-half, half + 1): c.P(cx + i, y + k, r[3] if i == -half else r[2] if i < 0 or half == 0 else r[1] if i < half else r[0])
        if k % 2 and half > 1: c.P(cx + half - 1, y + k, r[0]); c.P(cx - half + 1, y + k, r[1])
    c.P(cx, y - 1, INK); c.hl(cx - w, y + h - 1, 2 * w + 1, r[0], .5)

def castle(name, r, lit, sign=None, wave=0):
    c = Canvas(24, 32); s = STONE if lit else DARK; glow = '#ffe08a' if lit else '#0d0b11'
    for k in range(9): c.hl(12 + k // 2, 22 + k, 8 + k // 3, '#1a0e06', .30)                   # cast shadow on the map
    c.ell(11, 29, 10, 2.2, '#1a0e06', .3)
    c.ell(10, 28, 9.5, 2.6, '#5a4a34' if lit else '#3a342e'); c.ell(9, 27.4, 8, 1.8, '#8a7450' if lit else '#4c453c')   # the rock it stands on
    tower(c, 7, 13, 6, 24, s); spire(c, 10, 7, 6, 4, r)                    # the keep, behind
    tower(c, 2, 18, 4, 28, s); spire(c, 3, 13, 5, 2, r)
    tower(c, 14, 18, 4, 28, s); spire(c, 16, 13, 5, 2, r)
    c.rect(5, 21, 10, 8, INK)                                             # the wall between, with battlements
    for y in range(22, 28):
        for x in range(6, 14): c.P(x, y, s[2] if (x + (y // 2) * 2) % 4 else s[1])
    c.hl(6, 22, 8, s[4]); c.hl(6, 23, 8, '#000000', .25)
    for x in (6, 8, 11, 13): c.P(x, 21, s[4])
    for (x, y, h) in ((8, 25, 4), (9, 24, 5), (10, 24, 5), (11, 25, 4)): c.vl(x, y, h, INK)
    if lit: c.vl(9, 25, 4, '#ffb84a'); c.vl(10, 25, 4, '#d9822e'); c.P(9, 29, '#ffcf70', .8); c.P(10, 29, '#ffcf70', .8); c.hl(8, 30, 4, '#ffcf70', .35)
    else:
        for (x, y) in ((9, 25), (10, 26), (9, 27), (10, 28)): c.P(x, y, s[4])   # gate shut
    for x, y in ((3, 21), (16, 21), (9, 16), (10, 16)): c.vl(x, y, 2, glow)
    if lit: c.P(3, 23, '#ffb84a', .5); c.P(16, 23, '#ffb84a', .5); c.hl(9, 18, 2, '#ffb84a', .5)
    if sign:                                                              # a shield over the keep
        fill, light, shade, mark = sign
        for k, (a, b) in enumerate(((5, 15), (5, 15), (5, 15), (5, 15), (5, 15), (5, 15), (6, 14), (7, 13), (8, 12))):
            c.hl(a, k, b - a + 1, INK)
            if 0 < k < 8: c.hl(a + 1, k, b - a - 1, fill); c.P(a + 1, k, light); c.P(b - 1, k, shade)
        c.hl(6, 1, 9, light)
        if mark == '!': c.rect(9, 2, 2, 3, '#241300'); c.rect(9, 6, 2, 1, '#241300')
        else:
            for (x, y) in ((7, 4), (8, 5), (9, 6), (10, 5), (11, 4), (12, 3), (13, 2), (8, 4), (9, 5), (10, 4), (11, 3), (12, 2)): c.P(x, y, '#ffffff')
    elif lit:                                                             # someone is home: a pennant flies
        c.vl(10, 0, 7, '#e0b860')
        for k, h in enumerate((5, 4, 4, 3, 2, 1)):
            y = 0 + (1 if (k + wave) % 4 > 1 else 0); c.vl(11 + k, y, h, r[2]); c.P(11 + k, y, r[3]); c.P(11 + k, y + h - 1, r[1])
    c.save(os.path.join(HERE, name))

BLUE, AMBER, GREEN, GREY = ('#173a78', '#2a62bd', '#4a8ff0', '#a3c9ff'), ('#8a4e08', '#c8801e', '#f5b04a', '#ffe0a4'), ('#0f4a2c', '#1f7a4a', '#34ad70', '#8ee6b6'), ('#1d1b23', '#2d2a35', '#3f3b48', '#5a5665')
castle('working-1.png', BLUE, True); castle('working-2.png', BLUE, True, wave=2); castle('waiting.png', GREY, False)
castle('needs.png', AMBER, True, (AMBER[2], AMBER[3], AMBER[1], '!')); castle('done.png', GREEN, True, (GREEN[1], GREEN[3], GREEN[0], 'v'))

if len(sys.argv) > 2:
    big = Canvas(1040, 256); big.rect(0, 0, 1040, 256, '#d8c08c')
    for n, f in enumerate(('working-1', 'working-2', 'waiting', 'needs', 'done')):
        p = load_png(os.path.join(HERE, f + '.png'))
        for y in range(256):
            for x in range(192):
                q = p.buf[y // 8][x // 8]
                if q[3]: big.P(n * 208 + 8 + x, y, q[:3], q[3] / 255)
    big.save(sys.argv[2])
