"""Hearth pub redrawn at 15 x 10 tiles (240 x 160 px), shown at 3x. Wide and short: bar along the back,
seating in front, booths along the left, clear floor strip along the bottom, door gap at bottom centre.
Same pixlib, palette and rules as pub-lounge.py."""
import math, os
from pixlib import *

W, H = 240, 160
FL = 46                                   # first floor row
cv = Canvas(W, H, 11)
MAHOG = ('#0c0503', '#2a120a', '#3e1c10', '#5a2c18')
MAHOGL = ('#140804', '#4a2412', '#6a361c', '#8e4c28')
LEATH = ('#1a0c06', '#3e1e10', '#5a2e18', '#7a4424')
GREENL = ('#0a1a12', '#16382a', '#205040', '#2e6a52')
BRASS = ('#3a2608', '#8a6a24', '#c49a44', '#f0d488')
CARPET = ('#0c1a1c', '#142a2e', '#183236', '#20403f')
GLASS = ('#9fb8c8', '#c8dae4', '#e8f0f4')

# ---------------------------------------------------------------- ceiling: painted shards
cv.rect(0, 0, W, 9, '#3a1418')
SH = ['#c8443c', '#e0703a', '#d85a6a', '#e8a04a', '#4aa890', '#7a3a6a', '#f0c070', '#3a8ab0']
for k in range(32):
    x = (k * 37) % W; y = (k * 5) % 6; c = SH[k % len(SH)]
    for j in range(5):
        for i in range(10 - j * 2):
            cv.P(x + i + j * (1 if k % 2 else -1), y + j, c, .85)
cv.hl(0, 8, W, BRASS[1]); cv.hl(0, 9, W, MAHOG[0]); cv.hl(0, 10, W, MAHOG[3])

# ---------------------------------------------------------------- back wall: mahogany panels
cv.rect(0, 11, W, FL - 11, MAHOG[2])
for x in range(2, W, 12):
    cv.box(x + 1, 13, 9, 14, (MAHOG[1], MAHOG[1], MAHOG[2], MAHOG[3]), outline=False)
    cv.box(x + 1, 30, 9, 14, (MAHOG[1], MAHOG[1], MAHOG[2], MAHOG[3]), outline=False)
cv.hl(0, 28, W, MAHOG[3]); cv.hl(0, 29, W, MAHOG[0])

def arch_window(x, w):
    cv.rect(x - 1, 12, w + 2, 33, MAHOG[0])
    cv.rect(x, 17, w, 27, GLASS[0])
    cv.ell(x + w / 2, 17, w / 2, 5, GLASS[0])
    for j in range(12, 44):
        for i in range(x, x + w):
            if cv.buf[j][i][:3] == hx(GLASS[0]) and j < 28: cv.P(i, j, GLASS[1], .5 * (1 - (j - 12) / 16))
    cv.vl(x + w // 2, 13, 31, MAHOG[1])
    for yy in (22, 28): cv.hl(x, yy, w, MAHOG[1])
    cv.rect(x + 2, 30, w - 4, 2, '#c8c0a8')
    for i in range(x + 1, x + w - 1):
        cv.vl(i, 32, 11, '#efe8d6' if (i - x) % 3 else '#d8cfb8')
    cv.hl(x, 43, w, MAHOG[3]); cv.hl(x - 2, 44, w + 4, MAHOG[0])
arch_window(12, 28); arch_window(W - 40, 28)

# back bar: three arches of lit bottle shelves, centred
for n in range(3):
    ax = 105 + (n - 1) * 36 - 0
    cv.rect(ax - 2, 12, 34, FL - 12, MAHOG[0])
    cv.rect(ax, 18, 30, FL - 18, '#2a1408')
    cv.ell(ax + 15, 18, 15, 6, '#2a1408')
    for j in range(13, FL):
        for i in range(ax, ax + 30):
            if cv.buf[j][i][:3] == hx('#2a1408'): cv.P(i, j, '#ffb860', .30 * (1 - abs(i - ax - 15) / 18))
    for sy in (26, 34, 42):
        cv.hl(ax + 1, sy, 28, BRASS[2]); cv.hl(ax + 1, sy + 1, 28, MAHOG[0])
        for bx in range(ax + 2, ax + 28, 4):
            c = cv.rnd.choice(['#3a6a3a', '#6a3a1a', '#c08a3a', '#2a3a5a', '#8a2a2a', '#d8c8a0', '#4a2a10'])
            bh = cv.rnd.choice([5, 6, 7])
            cv.rect(bx, sy - bh + 3, 2, bh - 3, c); cv.vl(bx, sy - bh + 1, 2, c); cv.P(bx, sy - bh, '#f0d488')
            cv.vl(bx, sy - bh + 4, bh - 6, '#ffffff', .3)
    cv.P(ax + 15, 13, BRASS[3])
# clock above the centre arch
cv.rect(112, 9, 16, 3, MAHOG[0]); cv.hl(112, 9, 16, BRASS[2])
cv.disc(120, 15, 6, MAHOG[0]); cv.disc(120, 15, 5, BRASS[1]); cv.disc(120, 15, 4, '#f2ead6')
for a in range(12):
    cv.P(120 + round(3.2 * math.cos(a * math.pi / 6)), 15 + round(3.2 * math.sin(a * math.pi / 6)), '#3a2a1a')
cv.vl(120, 13, 3, '#1a1008'); cv.hl(120, 15, 2, '#1a1008')
# framed pictures between window and back bar
for (fx, fy) in ((52, 16), (52, 32), (181, 16), (181, 32)):
    cv.box(fx, fy, 4, 6, (MAHOG[0], BRASS[1], '#d8cfb8', BRASS[3]))
    cv.rect(fx + 1, fy + 1, 2, 4, '#6a6a6a')

# ---------------------------------------------------------------- floor: teal carpet with a small diamond
cv.rect(2, FL, W - 4, H - FL, CARPET[2])
for j in range(FL, H):
    for i in range(2, W - 2):
        u, v = (i + j) % 8, (i - j) % 8
        if u == 0 or v == 0: cv.P(i, j, CARPET[1])
        if u == 4 and v == 4: cv.P(i, j, CARPET[3])
for y in range(FL, FL + 12): cv.hl(2, y, W - 4, '#000000', .45 * (1 - (y - FL) / 12))
cv.vl(1, 0, H, MAHOG[3], .5); cv.vl(W - 2, 0, H, MAHOG[1])

# ---------------------------------------------------------------- the bar
cv.ell(120, 68, 66, 3, '#000000', .5)
cv.rect(54, 58, 132, 9, MAHOG[1])
for x in range(56, 184, 10): cv.box(x, 59, 8, 7, (MAHOG[0], MAHOG[1], MAHOG[2], MAHOG[3]), outline=False)
cv.hl(54, 66, 132, MAHOG[0])
cv.rect(52, 48, 136, 9, MAHOGL[2]); cv.hl(52, 48, 136, MAHOGL[3]); cv.hl(52, 56, 136, MAHOGL[0])
for i in range(58, 182, 2): cv.P(i, 50, '#ffffff', .18)
cv.hl(52, 57, 136, BRASS[2])
for k, tx in enumerate(range(80, 161, 10)):
    cv.rect(tx, 45, 2, 5, BRASS[1]); cv.vl(tx, 45, 5, BRASS[3])
    cv.rect(tx - 1, 40, 4, 5, ['#e8e0c8', '#3a1a10', '#c8443c', '#2a4a8a', '#e8a04a', '#205040', '#e8e0c8', '#3a1a10', '#c8443c'][k])
    cv.hl(tx - 1, 40, 4, '#ffffff'); cv.P(tx, 39, BRASS[3])
for (gx, gy) in ((60, 51), (176, 51)):
    cv.rect(gx, gy, 3, 4, '#c88a2a'); cv.hl(gx, gy, 3, '#f4ead0')

def stool(x, y, top=GREENL):
    cv.ell(x, y + 9, 5, 1.5, '#000000', .45)
    for dx in (-3, 3): cv.vl(x + dx, y + 2, 7, MAHOG[0])
    cv.hl(x - 3, y + 6, 7, MAHOG[1])
    cv.ell(x, y + 1, 5, 3, top[0]); cv.ell(x, y, 4, 2.5, top[2]); cv.hl(x - 2, y - 1, 3, top[3])
for sx in range(66, 175, 18): stool(sx, 76)

# ---------------------------------------------------------------- left wall, booths, right banquette
def banquette(x, y, h, side):
    cv.rect(x, y, 10, h, LEATH[2])
    for j in range(y + 2, y + h, 6): cv.hl(x + 1, j, 8, LEATH[1])
    back = x if side == 'l' else x + 7
    cv.rect(back, y - 2, 3, h + 2, LEATH[1]); cv.vl(back, y - 2, h + 2, LEATH[3] if side == 'l' else LEATH[1])
    cv.hl(x, y, 10, LEATH[3]); cv.hl(x, y + h, 10, LEATH[0])
    cv.rect(x, y + h + 1, 10, 3, '#000000', .35)
banquette(W - 13, 66, 76, 'r')
cv.rect(0, FL, 9, H - FL, MAHOG[1]); cv.vl(8, FL, H - FL, MAHOG[3]); cv.vl(0, FL, H - FL, MAHOG[0])
for wy in (52, 98):
    cv.rect(1, wy - 1, 7, 34, MAHOG[0])
    cv.rect(2, wy, 5, 32, GLASS[0]); cv.rect(2, wy, 5, 12, GLASS[1]); cv.hl(2, wy, 5, GLASS[2])
    cv.hl(2, wy + 10, 5, MAHOG[1])
    for j in range(wy + 14, wy + 32): cv.hl(2, j, 5, '#efe8d6' if j % 2 else '#d8cfb8')
    cv.hl(1, wy + 13, 7, '#c8c0a8')
    for j in range(wy, wy + 34):
        for i in range(9, 40):
            k = 1 - (i - 9) / 31
            if k > 0: cv.P(i, j, '#cfe0ff', .2 * k)
BY, BH = 50, 92
cv.rect(9, BY, 11, BH, LEATH[2]); cv.vl(9, BY, BH, LEATH[1]); cv.rect(9, BY, 3, BH, LEATH[1]); cv.vl(12, BY, BH, LEATH[3])
for j in range(BY + 4, BY + BH, 6):
    cv.P(15, j, LEATH[0]); cv.P(15, j - 1, LEATH[3]); cv.P(18, j + 3, LEATH[0]); cv.P(18, j + 2, LEATH[3])
cv.vl(20, BY, BH, LEATH[0]); cv.rect(21, BY, 2, BH, '#000000', .3)
for py in (94, 142):
    cv.rect(9, py - 6, 20, 7, MAHOG[2]); cv.hl(9, py - 6, 20, BRASS[2]); cv.hl(9, py - 5, 20, MAHOG[3]); cv.hl(9, py, 20, MAHOG[0])
    for bx in (12, 20): cv.box(bx, py - 3, 5, 2, (MAHOG[1], MAHOG[1], MAHOG[2], MAHOG[3]), outline=False)
    cv.rect(9, py + 1, 20, 2, '#000000', .35)

def table(x, y, tankard=True):
    cv.ell(x, y + 12, 9, 2.5, '#000000', .45)
    cv.rect(x - 1, y + 3, 3, 8, MAHOG[0]); cv.hl(x - 5, y + 11, 11, MAHOG[0])
    cv.ell(x, y + 1, 9, 5, MAHOGL[0]); cv.ell(x, y, 8, 4.2, MAHOGL[2]); cv.ell(x - 2, y - 1, 4, 1.6, MAHOGL[3])
    if tankard:
        cv.rect(x + 2, y - 4, 3, 4, STEEL[2]); cv.vl(x + 2, y - 4, 4, STEEL[3]); cv.P(x + 5, y - 3, STEEL[1])
        cv.rect(x - 4, y - 3, 2, 3, '#c88a2a'); cv.P(x - 4, y - 3, '#f4ead0')
for (tx, ty) in ((38, 76), (38, 116), (W - 38, 84), (W - 38, 120)):
    table(tx, ty)
    stool(tx + (14 if tx < 120 else -14), ty + 2)
table(120, 112); stool(104, 114); stool(136, 114); stool(120, 128)

tallplant(cv, W - 26, 64)

# ---------------------------------------------------------------- globe pendants
for (px, chain) in ((84, 18), (120, 14), (156, 18)):
    cv.vl(px, 9, chain, '#1a1008')
    cv.disc(px, 9 + chain + 5, 5, '#f4ead0'); cv.disc(px - 1, 9 + chain + 4, 3, '#ffffff')
    cv.hl(px - 5, 9 + chain + 5, 11, BRASS[1]); cv.hl(px - 2, 9 + chain - 1, 5, BRASS[2])

# ---------------------------------------------------------------- front wall lip with the door gap (x 112-128)
for (a, b) in ((0, 112), (128, 240)):
    cv.rect(a, 157, b - a, 3, '#0b0705'); cv.hl(a, 157, b - a, MAHOG[3])
cv.rect(114, 157, 12, 3, '#5a2e18'); cv.hl(114, 157, 12, '#7a4424')
cv.save(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'pub-lounge-160.png')); print('ok')
