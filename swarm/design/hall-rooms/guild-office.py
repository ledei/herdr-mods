"""Draws the Guildmaster's office as one 256x160 pixel-art PNG (stdlib only).
Light comes from the window (top centre) and the lamps; every object gets an outline,
a lit top/left edge and a shaded bottom/right edge, 3-4 shades per material."""
import math, os, random, struct, zlib

W, H = 256, 160
buf = [[(0, 0, 0, 0)] * W for _ in range(H)]
rnd = random.Random(7)

def hx(c):
    c = c.lstrip('#'); return tuple(int(c[i:i+2], 16) for i in (0, 2, 4))

def P(x, y, c, a=1.0):
    x, y = int(x), int(y)
    if not (0 <= x < W and 0 <= y < H): return
    r, g, b = hx(c) if isinstance(c, str) else c
    R, G, B, A = buf[y][x]
    if A == 0 or a >= 1: buf[y][x] = (r, g, b, 255) if a >= 1 else (r, g, b, int(255 * a)); return
    buf[y][x] = (int(R + (r - R) * a), int(G + (g - G) * a), int(B + (b - B) * a), 255)

def rect(x, y, w, h, c, a=1.0):
    for j in range(int(y), int(y + h)):
        for i in range(int(x), int(x + w)): P(i, j, c, a)

def hl(x, y, w, c, a=1.0): rect(x, y, w, 1, c, a)
def vl(x, y, h, c, a=1.0): rect(x, y, 1, h, c, a)

def box(x, y, w, h, ramp, outline=True):
    """ramp = (outline, dark, mid, light)"""
    o, d, m, l = ramp
    rect(x, y, w, h, m)
    hl(x, y, w, l); vl(x, y, h, l)
    hl(x, y + h - 1, w, d); vl(x + w - 1, y, h, d)
    if outline:
        hl(x - 1, y - 1, w + 2, o); hl(x - 1, y + h, w + 2, o)
        vl(x - 1, y, h, o); vl(x + w, y, h, o)

def disc(cx, cy, r, c, a=1.0):
    for j in range(int(cy - r), int(cy + r) + 1):
        for i in range(int(cx - r), int(cx + r) + 1):
            if (i - cx) ** 2 + (j - cy) ** 2 <= r * r: P(i, j, c, a)

def ell(cx, cy, rx, ry, c, a=1.0):
    for j in range(int(cy - ry), int(cy + ry) + 1):
        for i in range(int(cx - rx), int(cx + rx) + 1):
            if ((i - cx) / rx) ** 2 + ((j - cy) / ry) ** 2 <= 1: P(i, j, c, a)

# ---------- palette ramps ----------
EBONY = ('#070504', '#0f0b08', '#1a140f', '#2c2219')
WOOD = ('#160b05', '#3a2010', '#5a3318', '#7e4a24')
WOODL = ('#1a0e06', '#5a3418', '#7e4a24', '#a8683a')
GOLD = ('#3a2608', '#7a5a1e', '#b08a3a', '#e8c878')
RED = ('#24060a', '#4a1018', '#6e1c26', '#9a3040')
GREENW = ('#0e1a12', '#1a2e22', '#223a2c', '#2e4c3a')
CREAM = ('#6a5a40', '#b8a880', '#dcceaa', '#f4ead0')
STEEL = ('#141518', '#3a3d44', '#6a6e78', '#b8bcc6')
TERRA = ('#3a1a0c', '#7a3a1c', '#a8562c', '#d8804a')
LEAF = ('#0f2a14', '#1f4a24', '#3a7a32', '#6ab04a', '#9ad060')
NAVY = ('#0a0e1c', '#141c34', '#22305a', '#3a4c80')

# ---------- ceiling: coffers ----------
rect(0, 0, W, 17, EBONY[1])
for i in range(6):
    x = 3 + i * 42
    rect(x, 1, 38, 12, EBONY[0])
    box(x + 1, 2, 36, 10, (EBONY[0], EBONY[1], '#120d09', EBONY[3]), outline=False)
    hl(x + 3, 4, 32, GOLD[1]); hl(x + 3, 9, 32, GOLD[0]); vl(x + 3, 4, 6, GOLD[1]); vl(x + 34, 4, 6, GOLD[0])
    rect(x + 4, 5, 30, 4, '#0b0806')
hl(0, 13, W, GOLD[2]); hl(0, 14, W, GOLD[1]); hl(0, 15, W, EBONY[0]); hl(0, 16, W, EBONY[2])
for i in range(0, W, 4): P(i, 13, GOLD[3])          # dentil highlights

# ---------- walls: green damask, picture rail, wainscot ----------
rect(0, 17, W, 27, GREENW[2])
motif = [(3, 0), (4, 0), (2, 1), (5, 1), (3, 2), (4, 2), (1, 3), (6, 3), (3, 3), (4, 3), (2, 4), (5, 4), (3, 5), (4, 5), (3, 6), (4, 6)]
for ty in range(17, 44, 8):
    off = 4 if ((ty - 17) // 8) % 2 else 0
    for tx in range(-8, W, 8):
        for (mx, my) in motif:
            if ty + my < 43: P(tx + mx + off, ty + my, GREENW[3])
        P(tx + off + 3, ty + 3, '#3a5c48'); P(tx + off + 4, ty + 3, '#3a5c48')
hl(0, 22, W, GOLD[1]); hl(0, 23, W, GOLD[0])           # picture rail
hl(0, 43, W, GOLD[3]); hl(0, 44, W, GOLD[1]); hl(0, 45, W, EBONY[0])   # chair rail
rect(0, 46, W, 15, EBONY[2])
for i in range(8):
    x = 3 + i * 32
    box(x, 48, 26, 11, (EBONY[0], EBONY[1], EBONY[2], EBONY[3]), outline=False)
    rect(x + 2, 50, 22, 7, EBONY[1]); hl(x + 2, 50, 22, EBONY[0]); hl(x + 2, 56, 22, EBONY[3])
hl(0, 61, W, EBONY[3]); rect(0, 62, W, 2, EBONY[0])     # skirting

# ---------- floor: planks ----------
for row, y in enumerate(range(64, H, 5)):
    tone = WOOD[2] if row % 2 else '#4e2c15'
    rect(0, y, W, 5, tone)
    hl(0, y, W, WOOD[1])
    joint = (row * 37) % 48
    for x in range(joint, W, 48):
        vl(x, y + 1, 4, WOOD[0]); vl(x + 1, y + 1, 4, WOOD[3], .35)
    for _ in range(14):
        P(rnd.randrange(W), y + 2 + rnd.randrange(2), WOOD[3], .35)
# depth: darker near the wall
for y in range(64, 84):
    hl(0, y, W, '#000000', .35 * (1 - (y - 64) / 20))

# ---------- centre window ----------
cx, top = 128, 18
def in_arch(x, y, rx, ry, base_top, bottom):
    if y > bottom or y < base_top: return False
    if y >= base_top + ry: return abs(x - cx) <= rx
    return ((x - cx) / rx) ** 2 + ((y - (base_top + ry)) / ry) ** 2 <= 1
for y in range(15, 64):
    for x in range(88, 170):
        if in_arch(x, y, 37, 18, 16, 62):
            P(x, y, EBONY[2])
            if not in_arch(x, y, 35, 16, 18, 62): P(x, y, EBONY[3] if x < cx else EBONY[1])
for y in range(19, 60):
    for x in range(94, 163):
        if in_arch(x, y, 33, 15, 20, 59):
            t = (y - 20) / 39
            sky = [(156, 200, 224), (196, 222, 232), (232, 240, 216), (238, 228, 196)]
            k = min(3, int(t * 4 + ((x + y) % 2) * .25))
            P(x, y, sky[k])
# hills + trees seen through the glass
for x in range(94, 163):
    h1 = int(41 + 3 * math.sin(x / 9) + 2 * math.sin(x / 4))
    h2 = int(47 + 2 * math.sin(x / 6 + 1))
    for y in range(h1, 60):
        if in_arch(x, y, 33, 15, 20, 59): P(x, y, (126, 160, 112) if y < h2 else (82, 130, 70))
    for y in range(h2, 60):
        if in_arch(x, y, 33, 15, 20, 59): P(x, y, (70, 118, 60) if (x + y) % 3 else (60, 104, 52))
for (tx, ty, tr) in [(100, 46, 6), (108, 44, 5), (150, 43, 7), (157, 47, 5), (118, 50, 4), (138, 50, 4)]:
    disc(tx, ty, tr, LEAF[1]); disc(tx - 1, ty - 1, tr - 1, LEAF[2]); disc(tx - 2, ty - 2, max(1, tr - 3), LEAF[3])
    vl(tx, ty + tr - 1, 4, WOOD[1])
# mullions + glare
for y in range(20, 60):
    if in_arch(127, y, 33, 15, 20, 59): P(127, y, EBONY[2]); P(128, y, EBONY[3]); P(129, y, EBONY[1])
for x in range(94, 163):
    if in_arch(x, 38, 33, 15, 20, 59): P(x, 38, EBONY[3]); P(x, 39, EBONY[1])
for k in range(8):
    P(100 + k, 30 - k, '#ffffff', .45); P(133 + k, 33 - k, '#ffffff', .35)
# sill
box(89, 59, 78, 3, WOODL)

# ---------- drapes + valance ----------
def drape(x0, w, flip):
    for x in range(x0, x0 + w):
        k = (x - x0) % 4
        c = [RED[1], RED[2], RED[3], RED[2]][k]
        for y in range(17, 62):
            xx = x
            if y > 42:                      # flare below the tieback
                xx = x + (int((y - 42) / 6) * (-1 if flip else 1))
            P(xx, y, c)
    for y in range(17, 62): P(x0 + (w - 1 if flip else 0), y, RED[0])
    rect(x0, 40, w, 2, GOLD[2]); hl(x0, 40, w, GOLD[3]); P(x0 + w // 2, 42, GOLD[2]); P(x0 + w // 2, 43, GOLD[1])
drape(86, 8, False); drape(162, 8, True)
rect(84, 14, 88, 4, RED[2]); hl(84, 14, 88, RED[3]); hl(84, 13, 88, GOLD[1])
for i in range(84, 172, 8):
    for dx in range(8):
        d = int(2 * math.sin(math.pi * dx / 8))
        for y in range(18, 18 + d): P(i + dx, y, RED[2])
        P(i + dx, 18 + d, RED[0])
        if dx % 2 == 0: P(i + dx, 19 + d, GOLD[2])

# ---------- bookcases ----------
BOOK = [('#4a1010', '#7a2020', '#a03a30'), ('#3a2410', '#6a4020', '#946030'), ('#1c3420', '#2e5634', '#4a7a4a'),
        ('#1a2240', '#2c3a68', '#4a5a90'), ('#6a5020', '#a8823a', '#d8b060'), ('#5a4a38', '#a89470', '#d8c8a0')]
def bookcase(x, w):
    box(x, 17, w, 40, EBONY)
    rect(x - 2, 15, w + 4, 2, GOLD[2]); hl(x - 2, 15, w + 4, GOLD[3]); hl(x - 2, 17, w + 4, EBONY[0])
    rect(x + 2, 19, w - 4, 36, '#0b0806')
    for row in range(3):
        sy = 19 + row * 12
        xx = x + 3
        while xx < x + w - 4:
            if rnd.random() < .12 and xx < x + w - 9:           # ornament gap
                kind = rnd.choice(['globe', 'vase', 'stack'])
                if kind == 'globe':
                    disc(xx + 2, sy + 7, 2, '#7a9a6a'); P(xx + 1, sy + 6, '#b8d0a0'); vl(xx + 2, sy + 9, 2, GOLD[2])
                elif kind == 'vase':
                    rect(xx + 1, sy + 5, 3, 5, CREAM[2]); vl(xx + 1, sy + 5, 5, CREAM[3]); vl(xx + 3, sy + 5, 5, CREAM[1]); hl(xx + 1, sy + 4, 3, CREAM[1])
                else:
                    for k, c in enumerate([BOOK[0], BOOK[3], BOOK[4]]):
                        hl(xx, sy + 9 - k * 2, 5, c[1]); hl(xx, sy + 8 - k * 2, 5, c[2])
                xx += 6; continue
            bw = rnd.choice([2, 2, 3]); bh = rnd.choice([7, 8, 8, 9, 10])
            d, m, l = rnd.choice(BOOK)
            rect(xx, sy + 10 - bh, bw, bh, m); vl(xx, sy + 10 - bh, bh, l)
            if bw == 3: vl(xx + 2, sy + 10 - bh, bh, d)
            hl(xx, sy + 10 - bh, bw, d)
            if rnd.random() < .6: hl(xx, sy + 10 - bh + 2, bw, GOLD[2])
            if rnd.random() < .4: hl(xx, sy + 8, bw, GOLD[1])
            xx += bw
        rect(x + 2, sy + 10, w - 4, 2, WOODL[2]); hl(x + 2, sy + 10, w - 4, WOODL[3]); hl(x + 2, sy + 11, w - 4, WOOD[0])
    # cabinet base
    box(x - 1, 56, w + 2, 10, EBONY)
    half = (w + 2) // 2
    for k in range(2):
        dx = x - 1 + k * half
        rect(dx + 2, 58, half - 4, 6, EBONY[1]); hl(dx + 2, 58, half - 4, EBONY[0]); hl(dx + 2, 63, half - 4, EBONY[3])
        P(dx + half // 2, 61, GOLD[3]); P(dx + half // 2, 62, GOLD[1])
    for i in range(x - 2, x + w + 2):
        for j in range(66, 70): P(i, j, '#000000', .45 - (j - 66) * .1)
bookcase(46, 38); bookcase(172, 38)

# ---------- plants ----------
def pot(x, y, trail=False, size=1):
    w = 7 * size
    rect(x, y + 1, w, 5 * size, TERRA[2]); vl(x, y + 1, 5 * size, TERRA[3]); vl(x + w - 1, y + 1, 5 * size, TERRA[1])
    hl(x - 1, y, w + 2, TERRA[3]); hl(x - 1, y + 1, w + 2, TERRA[1]); hl(x + 1, y + 5 * size, w - 2, TERRA[0])
    cxp = x + w / 2
    for (dx, dy, r, c) in [(-3, -3, 3, 1), (3, -3, 3, 1), (0, -5, 3, 1), (-2, -4, 2, 2), (2, -5, 2, 2), (0, -7, 2, 2), (-3, -5, 1, 3), (1, -7, 1, 3), (3, -4, 1, 4)]:
        disc(cxp + dx * size, y + dy * size, r * size, LEAF[c])
    for (dx, dy) in [(-5, -3), (5, -3), (0, -9)]:
        P(cxp + dx * size, y + dy * size, LEAF[0])
    if trail:
        for side in (-1, 1):
            vx = int(cxp + side * 3)
            for k in range(9 + (side > 0) * 4):
                vy = y + 2 + k
                P(vx + (k // 3) % 2 * side, vy, LEAF[1])
                if k % 3 == 1:
                    P(vx + side * 1 + (k // 3) % 2 * side, vy, LEAF[3]); P(vx + side * 1 + (k // 3) % 2 * side, vy + 1, LEAF[2])
def lowpot(x, y):
    rect(x, y + 1, 6, 3, TERRA[2]); vl(x, y + 1, 3, TERRA[3]); vl(x + 5, y + 1, 3, TERRA[1]); hl(x - 1, y, 8, TERRA[3])
    for (dx, dy, r, c) in [(1, -1, 2, 1), (5, -1, 2, 1), (3, -2, 2, 2), (2, -2, 1, 3), (5, -2, 1, 3)]:
        disc(x + dx, y + dy, r, LEAF[c])
    for side, ln in ((-1, 11), (1, 15)):
        vx = x + (0 if side < 0 else 6)
        for k in range(ln):
            P(vx + ((k // 3) % 2) * side, y + 3 + k, LEAF[1])
            if k % 3 == 1: P(vx + side + ((k // 3) % 2) * side, y + 3 + k, LEAF[3]); P(vx + side + ((k // 3) % 2) * side, y + 4 + k, LEAF[2])
for px in (52, 76, 178, 202): lowpot(px, 14)
for px in (99, 125, 151): pot(px, 53)
pot(64, 73, size=1); pot(185, 73, size=1); pot(39, 70)

# ---------- LEFT CORNER: lounge nook ----------
rect(0, 17, 44, 27, '#000000', .28); rect(0, 46, 44, 15, '#000000', .2)
# framed painting
box(8, 25, 28, 17, GOLD)
rect(10, 27, 24, 13, (150, 190, 210)); rect(10, 33, 24, 7, (96, 140, 84)); rect(10, 37, 24, 3, (70, 110, 60))
disc(16, 33, 3, LEAF[1]); disc(29, 33, 3, LEAF[1]); rect(21, 33, 4, 3, CREAM[2]); P(22, 32, '#a04030'); P(23, 32, '#a04030')
# floor lamp
vl(3, 34, 32, GOLD[1]); vl(4, 34, 32, GOLD[3]); ell(4, 66, 4, 1.5, GOLD[1])
for y in range(26, 34):
    half = 3 + (y - 26) // 2
    for x in range(4 - half, 4 + half + 1): P(x, y, '#e8b870' if (x % 2) else '#d8a058')
hl(0, 26, 8, '#f4d8a0'); hl(0, 33, 9, '#a86a30')
# chesterfield sofa
box(5, 45, 38, 12, RED)
for j in range(47, 56, 3):
    for i in range(7 + (j // 3) % 2 * 2, 41, 4):
        P(i, j, RED[0]); P(i - 1, j - 1, RED[3])
box(1, 51, 7, 15, RED); hl(1, 51, 7, RED[3]); hl(2, 50, 5, RED[2])
box(40, 51, 7, 15, RED); hl(40, 51, 7, RED[3]); hl(41, 50, 5, RED[2])
box(8, 56, 32, 7, RED); vl(24, 56, 7, RED[1])
rect(8, 63, 32, 3, RED[1]); hl(8, 65, 32, RED[0])
for lx in (3, 44): rect(lx, 66, 2, 2, WOOD[1])
box(10, 51, 7, 6, GOLD); box(31, 51, 7, 6, ('#0c1a10', '#1c3a24', '#2e5634', '#4a7a4a'))
# nook rug
box(3, 74, 40, 24, ('#0c1a10', '#1c3a24', '#2e5634', '#4a7a4a'))
for i in range(5, 41, 3): P(i, 76, CREAM[2]); P(i, 95, CREAM[2])
for j in range(77, 95, 3): P(5, j, CREAM[2]); P(40, j, CREAM[2])
# round coffee table + cup + book
ell(23, 79, 11, 3, WOODL[2]); ell(23, 78, 10, 2, WOODL[3]); ell(23, 81, 11, 1, WOOD[1])
vl(22, 82, 9, WOOD[1]); vl(23, 82, 9, WOODL[2]); ell(23, 91, 4, 1, WOOD[1])
rect(17, 76, 4, 2, CREAM[3]); P(21, 76, CREAM[2]); ell(19, 78, 3, .6, CREAM[1])
box(26, 76, 5, 2, BOOK[0][:1] + BOOK[0])
# ottomans
for (ox, oy) in ((36, 83), (35, 91)):
    box(ox, oy, 7, 5, RED); P(ox + 3, oy + 2, RED[0])
# nook drape (privacy)
for x in range(44, 50):
    c = [RED[1], RED[2], RED[3], RED[2], RED[1], RED[0]][x - 44]
    vl(x, 17, 45, c)
hl(44, 17, 6, GOLD[2])

# ---------- RIGHT CORNER: coffee station ----------
rect(210, 38, 46, 15, '#d8d0c0')
for j in range(38, 53, 3):
    hl(210, j, 46, '#a8a090')
    for i in range(210 + (j // 3 % 2) * 3, 256, 6): vl(i, j, 3, '#a8a090')
    hl(210, j + 1, 46, '#f0ead8', .5)
# wall shelf with mugs and jars
box(211, 30, 43, 2, WOODL); P(214, 32, WOOD[1]); P(250, 32, WOOD[1])
for k, c in enumerate([CREAM, RED, ('#0c1a10', '#1c3a24', '#2e5634', '#4a7a4a'), CREAM, NAVY]):
    mx = 213 + k * 5
    box(mx, 25, 3, 4, c); P(mx + 3, 26, c[1]); P(mx + 3, 27, c[1])
for k in range(2):
    jx = 239 + k * 7
    box(jx, 23, 5, 6, ('#5a5040', '#9a9480', '#c8c4b4', '#eeeae0'))
    rect(jx, 26, 5, 3, '#4a2a16'); hl(jx, 22, 5, WOOD[2])
# CAFE sign (3x5 pixel font)
FONT = {'C': ['111', '100', '100', '100', '111'], 'A': ['010', '101', '111', '101', '101'],
        'F': ['111', '100', '110', '100', '100'], 'E': ['111', '100', '110', '100', '111']}
box(222, 16, 22, 8, EBONY); hl(221, 15, 24, GOLD[2])
for n, ch in enumerate('CAFE'):
    for j, rowbits in enumerate(FONT[ch]):
        for i, b in enumerate(rowbits):
            if b == '1': P(224 + n * 5 + i, 17 + j, CREAM[3])
# counter + cabinets
box(210, 52, 46, 3, WOODL)
box(211, 55, 45, 11, EBONY)
for k in range(3):
    dx = 212 + k * 15
    rect(dx + 1, 57, 12, 7, EBONY[1]); hl(dx + 1, 57, 12, EBONY[0]); hl(dx + 1, 63, 12, EBONY[3])
    P(dx + 7, 60, GOLD[3]); P(dx + 7, 61, GOLD[1])
for i in range(209, 256):
    for j in range(66, 70): P(i, j, '#000000', .45 - (j - 66) * .1)
# espresso machine
box(214, 39, 15, 13, STEEL)
rect(215, 40, 13, 2, STEEL[3]); P(217, 38, CREAM[3]); P(222, 38, CREAM[3]); P(226, 38, CREAM[3])
disc(218, 44, 2, CREAM[2]); P(218, 44, '#a02020'); P(219, 43, '#a02020')
rect(222, 43, 5, 2, '#1a1a1e'); hl(222, 45, 3, STEEL[3]); rect(223, 46, 3, 1, '#0a0a0c'); hl(224, 47, 6, '#0a0a0c')
rect(216, 50, 11, 1, STEEL[1]); for_ = [P(i, 50, STEEL[3]) for i in range(216, 227, 2)]
hl(214, 39, 15, '#a02020')
# grinder
rect(232, 43, 6, 9, STEEL[2]); vl(232, 43, 9, STEEL[3]); vl(237, 43, 9, STEEL[1])
for y in range(38, 43):
    w = 6 - (42 - y) // 2
    for x in range(235 - w // 2, 235 + w // 2 + 1): P(x, y, '#6a3a1c' if (x + y) % 2 else '#4a2410')
hl(232, 37, 6, STEEL[3])
# kettle
ell(243, 49, 3, 3, STEEL[2]); P(242, 47, STEEL[3]); hl(241, 45, 5, STEEL[1])
for k in range(4): P(246 + k, 48 - k // 2, STEEL[1])
# mug on the counter
box(249, 48, 3, 4, CREAM); P(252, 49, CREAM[1]); P(252, 50, CREAM[1])
# bar stools (pedestal)
for sx in (221, 239):
    ell(sx + 4, 94, 6, 1.5, '#000000', .4)
    ell(sx + 4, 93, 4, 1, GOLD[1]); hl(sx + 1, 92, 7, GOLD[3])
    vl(sx + 3, 80, 13, GOLD[1]); vl(sx + 4, 80, 13, GOLD[3]); vl(sx + 5, 80, 13, GOLD[0])
    ell(sx + 4, 87, 3, 1, GOLD[2]); hl(sx + 2, 86, 5, GOLD[3])
    ell(sx + 4, 78, 5, 2, RED[2]); hl(sx + 1, 76, 7, RED[3]); hl(sx, 78, 1, RED[1]); hl(sx + 1, 80, 7, RED[0])
    P(sx + 4, 78, RED[0])
# ---------- chandelier ----------
for y in range(0, 6): P(128, y, GOLD[3] if y % 2 else GOLD[1])
ell(128, 8, 3, 2, GOLD[2]); P(127, 7, GOLD[3])
for (w, y) in ((10, 10), (16, 14), (20, 18)):
    hl(128 - w, y, 2 * w + 1, GOLD[2]); hl(128 - w, y + 1, 2 * w + 1, GOLD[0])
    for i in range(128 - w, 128 + w + 1, 4):
        P(i, y - 1, '#f4ead0'); P(i, y - 2, '#ffe08a')
        for k in range(1, 4): P(i, y + 1 + k, '#e8f0ff' if k % 2 else '#a8c0e0')
        P(i, y + 5, '#ffffff')
vl(128, 8, 12, GOLD[2]); ell(128, 21, 2, 2, GOLD[2]); P(128, 24, '#e8f0ff'); P(128, 25, '#ffffff')

# ---------- centre rug ----------
RX, RY, RW, RH = 58, 92, 140, 62
rect(RX, RY, RW, RH, NAVY[1])
rect(RX + 2, RY + 2, RW - 4, RH - 4, GOLD[2])
rect(RX + 3, RY + 3, RW - 6, RH - 6, '#5a1418')
for i in range(RX + 4, RX + RW - 4, 4):                 # border motif
    P(i, RY + 5, CREAM[2]); P(i + 1, RY + 6, GOLD[3]); P(i, RY + RH - 6, CREAM[2]); P(i + 1, RY + RH - 7, GOLD[3])
for j in range(RY + 4, RY + RH - 4, 4):
    P(RX + 5, j, CREAM[2]); P(RX + RW - 6, j, CREAM[2])
rect(RX + 8, RY + 8, RW - 16, RH - 16, GOLD[1])
rect(RX + 9, RY + 9, RW - 18, RH - 18, '#7a1e22')
for j in range(RY + 10, RY + RH - 10):                  # lattice field
    for i in range(RX + 10, RX + RW - 10):
        u, v = (i - RX) % 8, (j - RY) % 8
        if u == v or u == 7 - v: P(i, j, '#5a1418')
        if u == 4 and v == 4: P(i, j, CREAM[2])
        if (u, v) in ((0, 4), (4, 0)): P(i, j, NAVY[2])
mx, my = RX + RW // 2, RY + RH // 2
for j in range(RY + 10, RY + RH - 10):
    for i in range(RX + 20, RX + RW - 20):
        d = abs(i - mx) / 34 + abs(j - my) / 18
        if d <= 1: P(i, j, NAVY[1] if d < .82 else GOLD[2])
        if d <= .5: P(i, j, '#7a1e22' if d > .3 else CREAM[2])
        if .55 < d < .6: P(i, j, GOLD[3])
for j in range(RY, RY + RH, 2):                         # fringe
    P(RX - 1, j, CREAM[3]); P(RX - 2, j, CREAM[2]); P(RX + RW, j, CREAM[3]); P(RX + RW + 1, j, CREAM[2])

# window light falling on the floor
for j in range(64, 112):
    spread = (j - 64) * .5
    for i in range(int(98 - spread), int(158 + spread)):
        P(i, j, '#fff0c8', .10 * (1 - (j - 64) / 48))

# soft shadows under desk and chair (desk sits at 96,74)
ell(128, 117, 34, 3, '#000000', .45); ell(128, 135, 13, 2, '#000000', .4)

def write_png(path):
    raw = b''.join(b'\x00' + b''.join(struct.pack('BBBB', *px) for px in row) for row in buf)
    def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    png = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', W, H, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')
    open(path, 'wb').write(png)

write_png(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'guild-office.png'))
print('ok')
