"""Quota pods: one rustic cottage bedroom per agent that sleeps until its quota resets.
112 x 128 px (336 x 384 at 3x), smaller than a 128 x 144 smith room.
After a timber cabin room: dark beams, plank walls on the left and a dark green plaster wall on
the right, a wooden bed side-on along the left wall with a red blanket and a yellow pillow, a
landscape painting and horn candle sconces above it, a small arched mirror, a chest of drawers
with a basket and a scroll, a little desk with a bottle and bread under a warm window, a folding
screen with a green cloth, a second window, a trunk, and sun patches on dark floorboards.
Two layers: quota-cottage.png (behind the sleeper) and quota-cottage-front.png (blanket and
footboard over the sleeper)."""
import math, os, sys
sys.path.insert(0, os.path.dirname(__file__))
from pixlib import *

OUT = os.path.dirname(os.path.abspath(__file__))
W, H = 112, 128
BEAM = ('#2a1a0e', '#5a3e26', '#6e4c30', '#8e6a48')
PLK = ('#3a2412', '#8a6440', '#9a7048', '#b4895c')
GREENW = ('#8a7a5e', '#cdbd9c', '#dccdae', '#eadcc0')
WOODB = ('#1a0e06', '#5a3418', '#7a4a24', '#9a6230')
FLOORW = ('#2a160a', '#6a4424', '#7a5030', '#946640')
REDB = ('#2a0608', '#6a1418', '#8e2024', '#b8383a')
YEL = ('#5a4010', '#a88a30', '#c8a840', '#e8cc6a')
LINEN = ('#7a7468', '#bab4a6', '#d6d0c2', '#eee8da')
SUN = ('#f8e0a0', '#fff0c8', '#fffbe8')
KNIT = ('#6a5a44', '#a8946e', '#c4ae86', '#dccaa4')
IRON = ('#0c0a08', '#24201c', '#3a342c', '#544a40')

def window(cv, x, y, w, h):
    cv.rect(x - 2, y - 2, w + 4, h + 4, WOODB[1]); cv.hl(x - 2, y - 2, w + 4, WOODB[3])
    for j in range(y, y + h):
        cv.hl(x, j, w, SUN[1] if (j - y) < h * .6 else SUN[0])
    for gx in range(x + w // 2, x + w, w): cv.vl(gx, y, h, WOODB[1])
    cv.vl(x + w // 2, y, h, WOODB[1])
    for gy in range(y + 5, y + h, 5): cv.hl(x, gy, w, WOODB[1])
    cv.hl(x - 3, y + h + 2, w + 6, WOODB[3]); cv.hl(x - 3, y + h + 3, w + 6, WOODB[0])

def horn_sconce(cv, x, y):
    cv.rect(x - 1, y + 2, 3, 3, IRON[2])
    for k in range(5): cv.P(x - 2 - k // 2, y + 1 - k, '#d8ccb0'); cv.P(x - 1 - k // 2, y + 1 - k, '#a8987a')
    cv.vl(x, y - 3, 4, LINEN[3]); cv.P(x, y - 4, '#ffcc6a'); cv.P(x, y - 5, '#fff4c8')

def back():
    cv = Canvas(W, H, 61)
    cv.rect(0, 0, W, H, '#080503')
    # ---- dark ceiling planks and heavy beams
    cv.rect(2, 0, W - 4, 12, '#e8e2d4')
    for x in range(2, W - 2, 6): cv.vl(x, 0, 12, '#c8c0ae')
    for (y, h) in ((2, 4), (8, 4)):
        cv.rect(2, y, W - 4, h, BEAM[2]); cv.hl(2, y, W - 4, BEAM[3]); cv.hl(2, y + h - 1, W - 4, BEAM[0])
    # ---- left: vertical planks; right: dark green plaster
    for x in range(2, 62):
        k = (x // 5) % 3
        cv.vl(x, 12, 48, PLK[1 + k] if x % 5 else PLK[0])
    for _ in range(220):
        x = 2 + cv.rnd.randrange(60); y = 12 + cv.rnd.randrange(48)
        cv.vl(x, y, cv.rnd.choice([2, 3, 5]), cv.rnd.choice([PLK[0], PLK[3]]), .45)
    cv.rect(62, 12, W - 64, 48, GREENW[2])
    for _ in range(200): cv.P(62 + cv.rnd.randrange(W - 64), 12 + cv.rnd.randrange(48), cv.rnd.choice(GREENW[1::2]), .6)
    cv.vl(62, 12, 48, PLK[0]); cv.vl(63, 12, 48, PLK[3], .5)
    cv.hl(2, 59, W - 4, BEAM[0])
    # ---- painting, horn sconces, arched mirror
    cv.box(10, 16, 20, 14, ('#1a0e04', '#6a4a1e', '#8a6230', '#b0844a'))
    for j in range(18, 28):
        t = (j - 18) / 10
        cv.hl(12, j, 16, '#a8c0c8' if t < .4 else '#8a9aa8' if t < .7 else '#5a6a4a')
    for i in range(12, 28):
        top = 21 + int(4 * abs(math.sin((i - 12) / 3.2)))
        cv.vl(i, top, 26 - top, '#6a7a8a')
    horn_sconce(cv, 6, 24); horn_sconce(cv, 38, 24)
    for j in range(17, 31):
        for i in range(43, 51):
            if j > 21 or (i - 46.5) ** 2 + (j - 21) ** 2 <= 14:
                cv.P(i, j, '#c8a040' if (i in (43, 50) or j in (17, 30) or (i - 46.5) ** 2 + (j - 21) ** 2 > 8 and j <= 21) else '#d8d4c0')
    cv.vl(45, 20, 7, '#ffffff', .5)
    # ---- warm windows on the green wall
    window(cv, 68, 18, 10, 20); window(cv, 98, 18, 10, 20)
    for (wx, ww) in ((68, 10), (98, 10)):
        cv.hl(wx - 6, 14, ww + 12, IRON[2])
        for cx_ in (wx - 6, wx + ww + 2):
            for j in range(15, 58):
                for k in range(4): cv.P(cx_ + k, j, LINEN[3] if (k + j // 4) % 3 else LINEN[1], .9)
    for (wx, ww) in ((68, 10), (98, 10)):
        for j in range(18, 60):
            cv.hl(wx - 6, j, ww + 12, SUN[0], .05 * (1 - (j - 18) / 42))
    # ---- chest of drawers with a basket and a scroll
    cv.box(36, 42, 22, 17, WOODB)
    for j in (47, 52): cv.hl(36, j, 22, WOODB[0])
    for (x, y) in ((42, 44), (52, 44), (42, 49), (52, 49), (42, 54), (52, 54)): cv.P(x, y, '#c8a040')
    cv.rect(35, 41, 24, 2, WOODB[3])
    cv.rect(40, 31, 7, 6, LINEN[2]); cv.vl(40, 31, 6, LINEN[3]); cv.hl(39, 31, 9, LINEN[1])      # linen lamp
    cv.ell(43, 39, 2.5, 2, '#e8e0d0'); cv.P(42, 38, '#ffffff')
    cv.rect(51, 35, 4, 6, '#c8d4d4'); cv.vl(51, 35, 6, '#ffffff', .6)                          # vase
    for _ in range(28):
        x = 53 + cv.rnd.randrange(-5, 6); y = 26 + cv.rnd.randrange(0, 9)
        cv.P(x, y, '#f8f8f0'); cv.P(x, y + 1, '#6a8a5a')
    # ---- small desk with a bottle and bread, stool and a basket
    cv.box(66, 46, 16, 3, WOODB); cv.rect(67, 49, 2, 10, WOODB[1]); cv.rect(79, 49, 2, 10, WOODB[1])
    cv.rect(72, 40, 2, 6, '#2a4a3a'); cv.P(72, 39, '#3a6a4a'); cv.P(73, 38, '#2a4a3a')
    cv.ell(77, 45, 3, 1.5, '#a8682a'); cv.hl(75, 44, 4, '#d8984a')
    cv.box(71, 53, 6, 2, WOODB); cv.vl(72, 55, 4, WOODB[1]); cv.vl(75, 55, 4, WOODB[1])
    cv.ell(84, 57, 3, 2.5, '#8a6a3a'); [cv.vl(x, 55, 4, '#5a4022') for x in (82, 84, 86)]
    # ---- floorboards with sun patches
    for row, y in enumerate(range(60, 118, 5)):
        cv.rect(2, y, W - 4, 5, FLOORW[2] if row % 2 else FLOORW[1]); cv.hl(2, y, W - 4, FLOORW[0])
        for x in range((row * 19) % 31, W, 31): cv.vl(x, y + 1, 4, FLOORW[0])
        for _ in range(8): cv.hl(2 + cv.rnd.randrange(W - 8), y + 2, cv.rnd.choice([3, 5]), FLOORW[3], .4)
    for y in range(60, 72): cv.hl(2, y, W - 4, '#000000', .35 * (1 - (y - 60) / 12))
    for (x0, y0) in ((74, 92), (100, 100)):                               # window light on the floor
        for k, (dx, dy) in enumerate(((0, 0), (5, 0), (0, 5), (5, 5), (10, 5), (5, 10), (10, 10))):
            for j in range(4):
                cv.hl(x0 + dx + j // 2, y0 + dy + j, 4, '#d89848', .55)
    # ---- folding screen with a green cloth
    for k, x in enumerate((86, 92, 98)):
        cv.box(x, 28 + k, 5, 34 - k, WOODB)
        cv.rect(x + 1, 30 + k, 3, 30 - k, LINEN[2])
        cv.hl(x, 44 + k, 5, WOODB[0])
    for j in range(27, 44):
        w = 4 + (j - 27) // 4
        cv.hl(88, j, w, KNIT[2] if j % 3 else KNIT[1])
    cv.shadow(85, 63, 20, 3)
    # ---- trunk with iron straps (front right)
    cv.box(92, 82, 17, 11, WOODB); cv.rect(92, 82, 17, 3, WOODB[3]); cv.hl(92, 85, 17, WOODB[0])
    for x in (95, 105): cv.vl(x, 82, 11, IRON[2])
    cv.rect(99, 86, 3, 2, '#c8a040'); cv.shadow(91, 94, 19, 2)
    # ---- knit rug
    rx, ry, rw, rh = 6, 70, 62, 40
    cv.rect(rx, ry, rw, rh, KNIT[2])
    for y in range(ry, ry + rh):
        for x in range(rx, rx + rw):
            if (x + y) % 4 == 0: cv.P(x, y, KNIT[1], .6)
            if (x - y) % 4 == 0: cv.P(x, y, KNIT[3], .4)
    for (cx_, cy_) in ((20, 100), (52, 100)):
        for a in range(0, 360, 20): cv.P(cx_ + 4 * math.cos(math.radians(a)), cy_ + 2.5 * math.sin(math.radians(a)), KNIT[0])
    for x in range(rx, rx + rw, 2): cv.vl(x, ry + rh, 2, KNIT[1])
    # ---- bed along the left wall: headboard, mattress, pillows (the sleeper lies on these)
    cv.box(4, 44, 5, 32, WOODB)
    for j in range(48, 72, 6): cv.hl(5, j, 3, WOODB[1])
    cv.rect(9, 58, 46, 8, LINEN[2]); cv.hl(9, 58, 46, LINEN[3])
    cv.ell(14, 58, 5, 3, LINEN[3]); cv.ell(19, 59, 6, 3.5, KNIT[3]); [cv.vl(x, 57, 5, KNIT[1], .5) for x in range(15, 24, 2)]
    cv.save(os.path.join(OUT, 'quota-cottage.png'))
    # The Hall's 160 px room (pixlib.grow): the same floorboards on a taller canvas fill the new band.
    def band(c):
        c.rect(0, 0, W, c.H, '#080503')
        for row, y in enumerate(range(60, c.H - 8, 5)):
            c.rect(2, y, W - 4, 5, FLOORW[2] if row % 2 else FLOORW[1]); c.hl(2, y, W - 4, FLOORW[0])
            for x in range((row * 19) % 31, W, 31): c.vl(x, y + 1, 4, FLOORW[0])
            for _ in range(8): c.hl(2 + c.rnd.randrange(W - 8), y + 2, c.rnd.choice([3, 5]), FLOORW[3], .4)
    grow(cv, 120, band).save(os.path.join(OUT, 'quota-cottage-160.png'))

def front():
    f = Canvas(W, H, 62)
    # white linen duvet over the sleeper, falling down the side of the bed
    for j in range(58, 84):
        x0 = 22 if j < 66 else 18 - (j - 66) // 6
        f.hl(x0, j, 56 - x0, LINEN[2] if j < 66 else LINEN[1])
        if j < 66: f.hl(x0, j, 56 - x0, LINEN[3], .4 * (1 - (j - 58) / 8))
        for x in range(x0, 56, 6): f.P(x + (j % 3), j, LINEN[0], .35)
    f.hl(22, 58, 34, LINEN[3]); f.vl(22, 58, 8, LINEN[3])
    # chunky knit throw across the foot, fringe hanging down
    for j in range(58, 80):
        x0 = 36 + (j - 58) // 5
        f.hl(x0, j, 56 - x0, KNIT[2])
        for x in range(x0, 56):
            if (x + j) % 3 == 0: f.P(x, j, KNIT[1])
            if (x - j) % 4 == 0: f.P(x, j, KNIT[3])
    for x in range(40, 56, 2): f.vl(x, 80, 3, KNIT[1])
    # bed frame: side rail, foot post and footboard
    f.box(8, 82, 48, 4, WOODB); f.hl(8, 82, 48, WOODB[3])
    f.box(54, 52, 5, 40, WOODB); f.rect(53, 51, 7, 2, WOODB[3])
    for j in range(58, 80, 6): f.hl(55, j, 3, WOODB[1])
    f.box(5, 76, 4, 14, WOODB)
    f.ell(32, 92, 28, 2, '#000000', .45)
    f.save(os.path.join(OUT, 'quota-cottage-front.png'))
    grow(f, 120).save(os.path.join(OUT, 'quota-cottage-front-160.png'))

back(); front()
