"""Council (meeting) room redrawn as a gothic hall: 13 x 9 tiles (208 x 144 px), shown at 3x.
Cold misty light from three pointed leaded windows, warm light from candles. Same pixel rules
as the other rooms: outlines, lit top/left edges, 3-4 shades per material, contact shadows."""
import math, os
from pixlib import *

W, H = 208, 144
cv = Canvas(W, H, 13)
STONE = ('#121418', '#2a2e36', '#3a3f48', '#4e545e')
STONED = ('#0c0d10', '#1c1f25', '#262a31', '#32373f')
SLATE = ('#0e0f12', '#1a1c21', '#22252b', '#2e323a')
OAK = ('#0c0705', '#24160e', '#342016', '#4a3020')        # dark worn table
LEATH = ('#0e0a08', '#1e1612', '#2c211b', '#3e3026')      # dark tufted leather
IRON = ('#08080a', '#18181c', '#2a2a30', '#44444c')
BRONZE = ('#2a1a0a', '#6a4220', '#9a6232', '#c88a4a')
MIST = ('#5a8a90', '#7aa8aa', '#a8cccc')
FLAME = ('#ff9a3a', '#ffd27a', '#fff2c0')
ROSE = ('#3a0810', '#6a1420', '#9a2432', '#c84a52')
GOLDT = ('#3a2608', '#7a5a1e', '#b08a3a', '#e8c878')

# ---------------------------------------------------------------- vaulted ceiling
cv.rect(0, 0, W, 10, STONED[1])
for x in range(0, W, 52):
    for i in range(52):                                           # rib arcs
        y = int(8 - 6 * math.sin(math.pi * i / 52))
        cv.P(x + i, y, STONED[3]); cv.P(x + i, y + 1, STONED[0])
cv.hl(0, 10, W, STONED[0])

# ---------------------------------------------------------------- stone wall
cv.rect(0, 11, W, 45, STONE[2])
for row, y in enumerate(range(11, 56, 5)):
    cv.hl(0, y, W, STONE[1])
    for x in range((row % 2) * 6, W, 12):
        cv.vl(x, y + 1, 4, STONE[1]); cv.P(x + 1, y + 1, STONE[3])
for _ in range(260): cv.P(cv.rnd.randrange(W), 11 + cv.rnd.randrange(45), cv.rnd.choice([STONE[1], STONE[3]]), .5)

def gothic_window(x, w, top, bot):
    cx = x + w / 2
    def inside(i, j):
        if j >= top + w * .6: return x <= i < x + w
        # pointed arch: two arcs meeting at the top
        r = w * .8
        return ((i - (x + w - r)) ** 2 + (j - (top + w * .6)) ** 2 <= r * r and (i - (x + r)) ** 2 + (j - (top + w * .6)) ** 2 <= r * r and j >= top)
    for j in range(top - 2, bot + 2):                               # deep stone reveal
        for i in range(x - 2, x + w + 2):
            if inside(i, j + 1) or inside(i + 1, j) or inside(i - 1, j): cv.P(i, j, STONE[0])
    for j in range(top, bot):
        for i in range(x, x + w):
            if inside(i, j):
                t = (j - top) / (bot - top)
                c = MIST[2] if t < .25 else MIST[1] if t < .7 else MIST[0]
                cv.P(i, j, c)
                if (i - x + j) % 6 == 0 or (i - x - j) % 6 == 0: cv.P(i, j, '#2a4248', .7)   # diamond leading
    cv.vl(int(cx), top + 2, bot - top - 2, STONE[0])                # mullion
    cv.hl(x, int(top + w * .6) + 4, w, STONE[0])
    cv.hl(x - 3, bot, w + 6, STONE[3]); cv.hl(x - 3, bot + 1, w + 6, STONE[0])   # sill
for wx in (30, 94, 158): gothic_window(wx, 20, 15, 52)

def sconce(x, y):
    cv.rect(x - 1, y + 3, 3, 4, IRON[2]); cv.hl(x - 4, y + 3, 9, IRON[1]); cv.P(x, y + 7, IRON[0])
    for dx in (-3, 0, 3):
        cv.vl(x + dx, y, 3, '#e8e0c8'); cv.P(x + dx, y - 1, FLAME[1]); cv.P(x + dx, y - 2, FLAME[0])
for sx in (14, 72, 136, 194): sconce(sx, 30)

def banner(x, y):
    cv.hl(x - 2, y - 1, 12, IRON[2]); cv.P(x - 2, y - 2, IRON[3]); cv.P(x + 9, y - 2, IRON[3])      # rod
    for j in range(26):
        for i in range(8):
            if j > 20 and abs(i - 3.5) > (26 - j) * .8: continue                                 # swallow-tail point
            c = ROSE[2] if 1 <= i <= 6 else ROSE[1]
            cv.P(x + i, y + j, c)
    cv.vl(x, y, 21, ROSE[3]); cv.vl(x + 7, y, 21, ROSE[0])
    for j in (2, 19): cv.hl(x + 1, y + j, 6, GOLDT[2])
    cv.disc(x + 3.5, y + 10, 2.5, GOLDT[2]); cv.P(x + 3, y + 9, GOLDT[3]); cv.P(x + 4, y + 11, GOLDT[1])  # emblem
for bx in (56, 145): banner(bx, 15)
# side cabinets under the outer windows' corners
for cx_ in (4, 186):
    cv.box(cx_, 46, 18, 10, (OAK[0], OAK[1], OAK[2], OAK[3]))
    cv.rect(cx_ + 7, 41, 4, 5, BRONZE[2]); cv.vl(cx_ + 7, 41, 5, BRONZE[3]); cv.hl(cx_ + 6, 40, 6, BRONZE[1])
    for (dx, dy, c) in ((-2, -3, ROSE[2]), (1, -5, ROSE[1]), (4, -3, ROSE[2]), (0, -2, ROSE[3]), (3, -6, ROSE[3]), (6, -4, ROSE[1])):
        cv.vl(cx_ + 8 + dx // 2, 37 + dy // 2, 3, '#2a3a20'); cv.disc(cx_ + 8 + dx, 37 + dy, 1, c)

# ---------------------------------------------------------------- slate floor
cv.hl(0, 56, W, STONE[0])
cv.rect(0, 57, W, H - 57, SLATE[1])
for row, y in enumerate(range(57, H, 8)):
    for x in range(-(row % 2) * 8, W, 16):
        cv.box(x + 1, y + 1, 14, 6, (SLATE[0], SLATE[1], SLATE[2], SLATE[3]), outline=False)
        cv.hl(x, y, 16, SLATE[0]); cv.vl(x, y, 8, SLATE[0])
for y in range(57, 70): cv.hl(0, y, W, '#000000', .45 * (1 - (y - 57) / 13))
# mist light pools under the windows
for wx in (40, 104, 168):
    for j in range(58, 96):
        for i in range(wx - 14, wx + 14):
            k = 1 - abs(i - wx) / 14 - (j - 58) / 40
            if k > 0: cv.P(i, j, MIST[1], .10 * k)


# ---------------------------------------------------------------- oxblood runner rug under the table
RX0, RX1, RY0, RY1 = 34, 174, 68, 128
cv.rect(RX0, RY0, RX1 - RX0, RY1 - RY0, ROSE[1])
cv.rect(RX0 + 3, RY0 + 3, RX1 - RX0 - 6, RY1 - RY0 - 6, ROSE[0])
cv.rect(RX0 + 5, RY0 + 5, RX1 - RX0 - 10, RY1 - RY0 - 10, ROSE[1])
for i in range(RX0 + 3, RX1 - 3, 2): cv.P(i, RY0 + 3, GOLDT[1]); cv.P(i, RY1 - 4, GOLDT[1])
for j in range(RY0 + 3, RY1 - 3, 2): cv.P(RX0 + 3, j, GOLDT[1]); cv.P(RX1 - 4, j, GOLDT[1])
for j in range(RY0 + 8, RY1 - 8, 6):                                   # faded medallion pattern
    for i in range(RX0 + 10, RX1 - 10, 12):
        for (dx, dy) in ((0, -2), (-2, 0), (2, 0), (0, 2)): cv.P(i + dx + (6 if (j // 6) % 2 else 0), j + dy, ROSE[2], .7)
for _ in range(140): cv.P(RX0 + cv.rnd.randrange(RX1 - RX0), RY0 + cv.rnd.randrange(RY1 - RY0), ROSE[0], .4)   # wear
for i in range(RX0, RX1): cv.P(i, RY0 - 1, '#d8c8a0', .5) if i % 2 else None
for j in range(RY0, RY1, 2): cv.hl(RX0 - 2, j, 2, '#d8c8a0', .6); cv.hl(RX1, j, 2, '#d8c8a0', .6)                 # fringe
# ---------------------------------------------------------------- chairs (back row, behind the table)
def chair_back(x, y):
    cv.ell(x, y + 21, 8, 2, '#000000', .5)
    cv.rect(x - 7, y, 14, 16, LEATH[2]); cv.hl(x - 7, y, 14, LEATH[3]); cv.vl(x - 7, y, 16, LEATH[3]); cv.vl(x + 6, y, 16, LEATH[1])
    cv.ell(x, y, 7, 2, LEATH[2]); cv.hl(x - 5, y - 1, 10, LEATH[3])
    for (bx, by) in ((-3, 4), (3, 4), (0, 8), (-3, 12), (3, 12)): cv.P(x + bx, y + by, LEATH[0]); cv.P(x + bx, y + by - 1, LEATH[3])
    cv.hl(x - 8, y + 16, 16, LEATH[0])
for cx_ in (72, 104, 136): chair_back(cx_, 62)

# ---------------------------------------------------------------- long table
cv.ell(104, 104, 64, 4, '#000000', .55)
for lx in (52, 152):                                              # carved legs
    cv.rect(lx, 96, 6, 9, OAK[1]); cv.vl(lx, 96, 9, OAK[3]); cv.hl(lx - 1, 104, 8, OAK[0])
cv.rect(44, 76, 120, 20, OAK[2])
for j in range(77, 95, 3): cv.hl(46, j, 116, OAK[1], .6)          # long grain
for _ in range(70): cv.P(46 + cv.rnd.randrange(116), 77 + cv.rnd.randrange(18), OAK[3], .5)
cv.hl(44, 76, 120, OAK[3]); cv.vl(44, 76, 20, OAK[3]); cv.hl(44, 95, 120, OAK[0]); cv.vl(163, 76, 20, OAK[1])
cv.rect(44, 96, 120, 3, OAK[1]); cv.hl(44, 98, 120, OAK[0])         # table edge thickness
cv.hl(43, 75, 122, OAK[0]); cv.vl(43, 76, 23, OAK[0]); cv.vl(164, 76, 23, OAK[0])
def plate(x, y):
    cv.ell(x, y, 5, 2.5, BRONZE[1]); cv.ell(x, y, 3.5, 1.6, BRONZE[2]); cv.hl(x - 2, y - 1, 3, BRONZE[3])
for px in (72, 104, 136): plate(px, 80); plate(px, 91)
# centrepiece: bronze bowl with candles
cv.ell(104, 86, 7, 3, BRONZE[0]); cv.ell(104, 85, 6, 2.5, BRONZE[2]); cv.hl(100, 84, 5, BRONZE[3])
for dx in (-3, 0, 3):
    cv.vl(104 + dx, 79, 5, '#e8e0c8'); cv.P(104 + dx, 78, FLAME[1]); cv.P(104 + dx, 77, FLAME[0])

for gx in (86, 122):                                                    # goblets
    cv.rect(gx, 85, 3, 3, BRONZE[2]); cv.hl(gx, 85, 3, BRONZE[3]); cv.vl(gx + 1, 88, 2, BRONZE[1]); cv.hl(gx, 89, 3, BRONZE[1])
cv.rect(146, 83, 12, 8, '#e8dcb8'); cv.vl(152, 83, 8, '#a89470'); cv.hl(146, 83, 12, '#f4ead0')   # open ledger
for j in (85, 87, 89): cv.hl(147, j, 4, '#6a5a40', .6); cv.hl(153, j, 4, '#6a5a40', .6)
for k in range(6): cv.P(158 - k, 80 + k, '#f4f0e8')                                                  # quill
# ---------------------------------------------------------------- chairs (front row, facing the table)
def chair_front(x, y):
    cv.ell(x, y + 22, 8, 2, '#000000', .5)
    cv.rect(x - 6, y, 12, 6, LEATH[1]); cv.hl(x - 6, y, 12, LEATH[3])               # seat
    cv.rect(x - 7, y + 4, 14, 16, LEATH[2]); cv.hl(x - 7, y + 4, 14, LEATH[3])     # high back, seen from behind
    cv.vl(x - 7, y + 4, 16, LEATH[3]); cv.vl(x + 6, y + 4, 16, LEATH[1]); cv.hl(x - 7, y + 19, 14, LEATH[0])
    for (bx, by) in ((-3, 9), (3, 9), (0, 13), (-3, 17), (3, 17)): cv.P(x + bx, y + by, LEATH[0])
    for dx in (-6, 5): cv.vl(x + dx, y + 20, 2, OAK[0])
for cx_ in (72, 104, 136): chair_front(cx_, 98)

# ---------------------------------------------------------------- iron chandelier, hanging over the table
cv.vl(104, 10, 40, IRON[1])
cv.ell(104, 54, 18, 3, IRON[0]); cv.ell(104, 53, 17, 2, IRON[2])
cv.vl(104, 50, 8, IRON[2]); cv.disc(104, 58, 2, IRON[2])
for dx in (-16, -9, -2, 5, 12, 17):
    cx_ = 104 + dx - (1 if dx > 0 else 0)
    cv.vl(cx_, 47, 5, '#e8e0c8'); cv.P(cx_, 46, FLAME[1]); cv.P(cx_, 45, FLAME[2]); cv.P(cx_, 44, FLAME[0], .7)

# ---------------------------------------------------------------- floor urns with roses and lilies, iron candelabra
def urn(x, y):
    cv.ell(x, y + 1, 7, 2, '#000000', .5)
    cv.rect(x - 4, y - 9, 9, 9, BRONZE[2]); cv.vl(x - 4, y - 9, 9, BRONZE[3]); cv.vl(x + 4, y - 9, 9, BRONZE[1])
    cv.hl(x - 5, y - 10, 11, BRONZE[3]); cv.hl(x - 3, y - 1, 7, BRONZE[0])
    for k, (dx, dy) in enumerate(((-6, -18), (-3, -22), (0, -25), (3, -21), (6, -17), (-1, -15), (4, -14), (-5, -13))):
        cv.vl(x + dx // 2, y + dy + 2, -dy - 12, '#2a3a20')
        if k % 3 == 2: cv.disc(x + dx, y + dy, 1.5, '#f2ece0'); cv.P(x + dx, y + dy, '#e8c878')      # lily
        else: cv.disc(x + dx, y + dy, 1.5, ROSE[2 if k % 2 else 1]); cv.P(x + dx - 1, y + dy - 1, ROSE[3])
    for dx in (-7, 7): cv.P(x + dx, y - 11, '#3a5a2a'); cv.P(x + dx // 2, y - 12, '#4a6a32')
urn(14, 126); urn(194, 126)
def candelabra(x, y):
    cv.ell(x, y + 1, 5, 1.5, '#000000', .5)
    cv.vl(x, y - 28, 28, IRON[2]); cv.hl(x - 3, y, 7, IRON[1]); cv.hl(x - 5, y - 28, 11, IRON[2])
    for dx in (-5, 0, 5):
        cv.vl(x + dx, y - 33, 5, '#e8e0c8'); cv.P(x + dx, y - 34, FLAME[1]); cv.P(x + dx, y - 35, FLAME[0])
candelabra(36, 132); candelabra(172, 132)
# ---------------------------------------------------------------- front wall with the door
cv.rect(0, 134, 88, 10, '#08090b'); cv.rect(120, 134, 88, 10, '#08090b')
cv.hl(0, 134, 88, STONE[3]); cv.hl(120, 134, 88, STONE[3])
cv.vl(1, 0, 134, STONE[3], .4); cv.vl(W - 2, 0, 134, STONE[0])
cv.save(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'council-gothic.png'))
# The Hall's 160 px room (pixlib.grow): the same slate floor on a taller canvas fills the new band.
def band(c):
    c.rect(0, 57, W, c.H - 57, SLATE[1])
    for row, y in enumerate(range(57, c.H, 8)):
        for x in range(-(row % 2) * 8, W, 16):
            c.box(x + 1, y + 1, 14, 6, (SLATE[0], SLATE[1], SLATE[2], SLATE[3]), outline=False)
            c.hl(x, y, 16, SLATE[0]); c.vl(x, y, 8, SLATE[0])
    c.vl(1, 0, c.H, STONE[3], .4); c.vl(W - 2, 0, c.H, STONE[0])
big = grow(cv, 134, band)
big.save(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'council-gothic-160.png'))
# Front layers for the Hall, cut from the 160 px base so they match it pixel for pixel: the table (with what stands
# on it) hides the back row's legs; the high chair backs of the front row hide the lower half of whoever sits there.
def cut_layer(inside, name):
    f = Canvas(W, big.H)
    for y in range(big.H):
        for x in range(W):
            if inside(x, y): f.buf[y][x] = big.buf[y][x]
    f.save(os.path.join(os.path.dirname(os.path.abspath(__file__)), name))
cut_layer(lambda x, y: 42 <= x <= 166 and 74 <= y <= 106, 'council-table.png')
mask = Canvas(W, big.H)
cv = mask
for cx_ in (72, 104, 136): chair_front(cx_, 98)
cut_layer(lambda x, y: mask.buf[y][x][3] > 0 and y >= 102, 'council-chairs.png'); print('ok')
