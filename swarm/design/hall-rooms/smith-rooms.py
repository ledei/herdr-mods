"""Renders the six smith rooms (128x144 each, grown to 128x160 for the Hall: more floor, see pixlib.grow) as pixel art. The real Keep desk, chair,
character and the scrolling code screen are layered on top by the board, at desk (32,38)."""
import math, os, sys
sys.path.insert(0, os.path.dirname(__file__))
from pixlib import *

OUT = os.path.dirname(os.path.abspath(__file__))
W, H = 128, 144
DX, DY = 32, 38          # where the board places the Keep desk

def shell(cv, ceil, wall, floor, skirt=EBONY):
    cv.rect(0, 0, W, H, '#0b0907')
    ceil(cv); wall(cv); floor(cv)
    # the same floor on a taller canvas, for the Hall's 160 px rooms (pixlib.grow)
    cv.band = lambda c: (c.rect(0, 0, W, c.H, '#0b0907'), floor(c), c.vl(1, 0, c.H, skirt[3], .5), c.vl(W - 2, 0, c.H, skirt[1]))
    cv.hl(2, 57, W - 4, skirt[3]); cv.rect(2, 58, W - 4, 2, skirt[0])
    for y in range(60, 76): cv.hl(2, y, W - 4, '#000000', .35 * (1 - (y - 60) / 16))   # depth toward the wall
    # front wall with doorway
    cv.rect(0, 134, 52, 10, '#0b0907'); cv.rect(76, 134, 52, 10, '#0b0907')
    cv.hl(0, 134, 52, skirt[3]); cv.hl(76, 134, 52, skirt[3])
    cv.vl(1, 0, 134, skirt[3], .5); cv.vl(W - 2, 0, 134, skirt[1])
    # desk + chair contact shadows
    cv.ell(64, 81, 34, 2.5, '#000000', .5); cv.ell(64, 98, 12, 2, '#000000', .45)

def planks(cv, ramp, y0=60, y1=None, h=5, seed=0):
    y1 = y1 or cv.H
    for row, y in enumerate(range(y0, y1, h)):
        cv.rect(2, y, W - 4, h, ramp[2] if row % 2 else ramp[1])
        cv.hl(2, y, W - 4, ramp[0])
        for x in range((row * 29 + seed) % 40, W, 40):
            cv.vl(x, y + 1, h - 1, ramp[0]); cv.vl(x + 1, y + 1, h - 1, ramp[3], .35)
        for _ in range(6): cv.P(2 + cv.rnd.randrange(W - 4), y + 2 + cv.rnd.randrange(h - 3), ramp[3], .35)

# ---------------------------------------------------------------- 1 hobbit
def hobbit():
    cv = Canvas(W, H, 1)
    PL = ('#4a3218', '#9a7444', '#b88c58', '#d4a870')
    def ceil(c): c.rect(2, 0, W - 4, 6, WOOD[1]); c.hl(2, 5, W - 4, WOOD[0]); [c.vl(x, 0, 6, WOOD[3]) for x in range(10, W, 18)]
    def wall(c):
        c.rect(2, 6, W - 4, 51, PL[2])
        for _ in range(260): c.P(2 + c.rnd.randrange(W - 4), 6 + c.rnd.randrange(51), PL[c.rnd.choice([1, 3])], .5)
    def floor(c): planks(c, ('#2a160a', '#6a4020', '#7e4c26', '#a8683a'), seed=7)
    shell(cv, ceil, wall, floor, WOOD)
    # timber posts + arch beam
    for x in (2, 120): cv.box(x, 6, 6, 52, WOOD, outline=False)
    for x in range(8, 120):
        t = (x - 64) / 56
        y = int(10 + 22 * t * t)
        for k in range(4): cv.P(x, y + k, [WOOD[3], WOOD[2], WOOD[2], WOOD[1]][k])
    # round window with meadow, ivy
    cx, cy, R = 64, 22, 12
    for j in range(cy - R - 2, cy + R + 3):
        for i in range(cx - R - 2, cx + R + 3):
            d = math.hypot(i - cx, j - cy)
            if d <= R:
                t = (j - (cy - R)) / (2 * R)
                cv.P(i, j, (176, 214, 236) if t < .5 else ((120, 178, 90) if t < .62 else (82, 140, 62)))
            elif d <= R + 2.4: cv.P(i, j, WOODL[3] if (i < cx and j < cy) else WOODL[1])
    cv.vl(cx, cy - R, 2 * R, WOODL[2]); cv.hl(cx - R, cy, 2 * R, WOODL[2]); cv.disc(cx + 5, cy - 5, 2, '#fff4c0')
    for a in range(0, 360, 14):
        x = cx + (R + 3) * math.cos(math.radians(a)); y = cy + (R + 3) * math.sin(math.radians(a))
        if a % 28: cv.P(x, y, LEAF[2]); cv.P(x + 1, y, LEAF[3])
    # bookshelf left
    cv.box(9, 18, 20, 39, WOOD)
    for r in range(3): books(cv, 11, 20 + r * 12, 16); cv.rect(10, 30 + r * 12, 18, 2, WOODL[2])
    # map scroll + hat on peg (right)
    cv.box(100, 16, 17, 13, CREAM); [cv.hl(102, 19 + k * 3, 12 - k * 3, CREAM[0]) for k in range(3)]; cv.P(110, 23, '#a02020')
    cv.rect(99, 15, 19, 1, CREAM[1]); cv.rect(99, 29, 19, 1, CREAM[1])
    cv.P(108, 33, WOOD[0]); cv.ell(108, 38, 8, 1.5, '#4a3a28'); cv.box(104, 33, 9, 5, ('#2a2016', '#4a3a28', '#5e4a32', '#7a6244')); cv.hl(104, 36, 9, '#a8783a')
    # barrel, chest with candle, papers, round rug, fern, mushrooms
    cv.ell(64, 116, 30, 9, '#3a5a2a'); cv.ell(64, 116, 26, 7, '#c9a45a'); cv.ell(64, 116, 22, 6, '#5a7a3a'); cv.ell(64, 116, 14, 4, '#a8562c'); cv.ell(64, 116, 8, 2, '#c9a45a')
    cv.box(8, 70, 14, 20, WOODL); [cv.vl(x, 70, 20, WOOD[1]) for x in (11, 15, 19)]
    cv.hl(8, 73, 14, STEEL[1]); cv.hl(8, 86, 14, STEEL[1]); cv.ell(15, 70, 7, 1.5, WOODL[3]); cv.shadow(7, 91, 17, 3)
    cv.box(101, 78, 20, 12, WOODL); cv.rect(101, 78, 20, 4, WOOD[2]); cv.hl(101, 78, 20, WOODL[3])
    cv.vl(106, 78, 12, STEEL[1]); cv.vl(115, 78, 12, STEEL[1]); cv.rect(110, 83, 2, 3, GOLD[3]); cv.shadow(100, 91, 23, 3)
    cv.rect(113, 72, 2, 6, CREAM[3]); cv.P(113, 71, '#ffb84a'); cv.P(114, 70, '#ffe08a')
    for (x, y) in ((30, 102), (40, 108), (88, 104), (94, 112), (24, 118)):
        cv.box(x, y, 5, 4, CREAM, outline=False); cv.hl(x + 1, y + 1, 3, CREAM[0]); cv.P(x, y + 4, '#000000', .3)
    tallplant(cv, 108, 132); pot(cv, 12, 104)
    for (x, y) in ((30, 92), (34, 94)):
        cv.hl(x, y, 3, '#c83a3a'); cv.hl(x - 1, y + 1, 5, '#a02020'); cv.P(x, y, '#ffffff'); cv.vl(x + 1, y + 2, 2, CREAM[3])
    cv.save(os.path.join(OUT, 'smith-1.png')); grow(cv, 134, cv.band).save(os.path.join(OUT, 'smith-1-160.png'))

# ---------------------------------------------------------------- 2 lofi
def lofi():
    cv = Canvas(W, H, 2)
    WL = ('#2a1e2a', '#4a3a48', '#5a4858', '#6e5a6a')
    def ceil(c): c.rect(2, 0, W - 4, 6, WL[0]); c.hl(2, 5, W - 4, WL[1])
    def wall(c):
        c.rect(2, 6, W - 4, 51, WL[2])
        for y in range(6, 57, 2):
            for x in range(2 + (y // 2) % 2, W - 2, 2): c.P(x, y, WL[1], .35)
    def floor(c): planks(c, ('#140c08', '#3a2416', '#46301c', '#6a4a2c'), seed=3)
    shell(cv, ceil, wall, floor, ('#120a0a', '#2a1a14', '#3a2418', '#5a3a24'))
    # big dusk window
    x0, y0, w, h = 30, 9, 68, 32
    cv.box(x0 - 2, y0 - 2, w + 4, h + 4, ('#0b0807', '#1a1210', '#2a1e18', '#4a3424'), outline=True)
    sky = [(70, 64, 120), (128, 84, 132), (200, 104, 122), (240, 150, 120), (252, 200, 150)]
    for j in range(h):
        t = j / h * 4.2
        for i in range(w):
            k = min(4, int(t + ((i + j) % 2) * .35))
            cv.P(x0 + i, y0 + j, sky[k])
    cv.disc(64, y0 + 22, 5, (255, 230, 170)); cv.disc(64, y0 + 22, 3, (255, 246, 214))
    for i in range(w):
        m1 = int(y0 + 21 - 7 * abs(math.sin((i + 6) / 11)))
        for j in range(m1, y0 + h): cv.P(x0 + i, j, (110, 92, 140) if j < y0 + 26 else (70, 60, 100))
    for (tx, th) in ((4, 22), (12, 15), (22, 11), (44, 12), (55, 20), (63, 16)):
        for j in range(th):
            half = j // 3 + 1
            for i in range(-half, half + 1): cv.P(x0 + tx + i, y0 + h - th + j, (28, 46, 50) if i < half - 1 else (20, 34, 38))
    cv.vl(64, y0, h, '#1a1210'); cv.hl(x0, y0 + 15, w, '#1a1210')
    for i in range(x0, x0 + w, 3): cv.P(i, y0 + 1, '#ffd88a'); cv.P(i + 1, y0 + 2, '#000000', .3)    # fairy lights
    cv.rect(x0 - 2, y0 + h + 2, w + 4, 2, '#5a3a24'); cv.hl(x0 - 2, y0 + h + 2, w + 4, '#7a5234')
    # bookshelf left (tall)
    cv.box(4, 8, 20, 49, ('#120a08', '#2a1a14', '#3a2418', '#5a3a24'))
    for r in range(4): books(cv, 6, 10 + r * 12, 16); cv.rect(5, 20 + r * 12, 18, 2, '#5a3a24')
    # print + headphones (right)
    cv.box(104, 12, 16, 20, CREAM); cv.disc(112, 19, 4, '#e0703a'); cv.hl(107, 26, 10, '#3a3a3a'); cv.hl(107, 28, 6, '#8a8a8a')
    cv.P(111, 36, '#1a1a1a'); [cv.P(108 + int(4 * math.cos(math.radians(a))), 40 + int(4 * math.sin(math.radians(a))), '#2a2a32') for a in range(180, 361, 15)]
    cv.rect(103, 40, 3, 4, '#c9453a'); cv.rect(116, 40, 3, 4, '#c9453a')
    # rug, record crate, cat, plants, light from window
    cv.ell(64, 116, 34, 10, '#8a3a2a'); cv.ell(64, 116, 30, 8, '#b85a3a'); cv.ell(64, 116, 22, 5, '#8a3a2a')
    cv.box(100, 92, 20, 12, WOODL)
    for i in range(102, 118, 3): cv.vl(i, 88, 5, '#141414'); cv.P(i, 88, '#e0703a' if i % 2 else '#3a6a8a')
    cv.shadow(99, 105, 23, 3)
    cv.ell(28, 112, 6, 3, '#c9884a'); cv.ell(23, 110, 3, 2.5, '#c9884a'); cv.P(21, 107, '#c9884a'); cv.P(24, 107, '#c9884a'); cv.hl(30, 114, 6, '#c9884a')
    cv.P(22, 110, '#3a2a1a'); cv.hl(26, 110, 6, '#e0a868')
    tallplant(cv, 8, 132); pot(cv, 106, 84)
    for j in range(60, 100):
        s = (j - 60) * .6
        for i in range(int(40 - s), int(88 + s)): cv.P(i, j, '#ffcf8a', .12 * (1 - (j - 60) / 40))
    cv.save(os.path.join(OUT, 'smith-2.png')); grow(cv, 134, cv.band).save(os.path.join(OUT, 'smith-2-160.png'))

# ---------------------------------------------------------------- 3 imperial
def imperial():
    cv = Canvas(W, H, 3)
    PN = ('#0e0b09', '#1e1915', '#2a231e', '#3a3028')
    def ceil(c):
        c.rect(2, 0, W - 4, 6, '#0b0908')
        for x in range(4, W - 4, 20): c.box(x, 1, 18, 3, ('#050404', '#0e0b09', '#16120f', '#2a231e'), outline=False)
    def wall(c):
        c.rect(2, 6, W - 4, 51, PN[2])
        for x in range(4, W - 4, 12):
            c.box(x, 10, 10, 44, PN, outline=False); c.rect(x + 2, 12, 6, 40, PN[1]); c.vl(x + 2, 12, 40, PN[0]); c.vl(x + 7, 12, 40, PN[3])
    def floor(c):
        cx, cy = 64, 104
        for j in range(60, c.H):
            for i in range(2, W - 2):
                a = (math.degrees(math.atan2(j - cy, i - cx)) + 360) % 360
                k = int(a // 45) % 2
                r = math.hypot((i - cx) / 1.6, j - cy)
                base = ['#45454c', '#5c5c64'][k] if r > 22 else ['#5c5c64', '#45454c'][k]
                c.P(i, j, base)
                if abs(r - 22) < .6 or abs(r - 40) < .6: c.P(i, j, '#7a7a84')
                if (i * 7 + j * 13) % 17 == 0: c.P(i, j, '#ffffff', .06)
    shell(cv, ceil, wall, floor, PN)
    # tall bright windows
    for x in (4, 110):
        cv.box(x, 8, 14, 48, ('#050404', '#0e0b09', '#16120f', '#2a231e'))
        for j in range(10, 54):
            for i in range(x + 2, x + 12): cv.P(i, j, (246, 248, 250) if j < 44 else (200, 220, 200))
        cv.vl(x + 7, 10, 44, '#0e0b09'); cv.hl(x + 2, 32, 10, '#0e0b09')
        for k in range(4): cv.P(x + 3 + k, 40 + k, (120, 160, 120))
    # back-lit slotted wall panel
    cv.box(34, 7, 60, 30, ('#3a3020', '#c8b48a', '#f2e2b8', '#fff6dc'))
    for col in range(9):
        x = 37 + col * 6.3; y = 9
        while y < 34:
            hgt = cv.rnd.choice([3, 4, 6, 8])
            if y + hgt > 34: break
            cv.rect(x, y, 2, hgt, '#2a2018'); cv.P(x, y, '#3a2e22')
            y += hgt + cv.rnd.choice([1, 2])
    cv.vl(64, 7, 30, PN[1])
    # ring pendant light
    cv.vl(64, 0, 30, '#6a6a70')
    for a in range(0, 360, 6):
        cv.P(64 + 13 * math.cos(math.radians(a)), 33 + 3 * math.sin(math.radians(a)), '#ffffff')
    # trooper statue (front-left), standing on the floor
    t = ('#1a1c22', '#a8acb6', '#dcdfe6', '#ffffff')
    cv.box(12, 46, 10, 9, t); cv.hl(13, 49, 8, '#14161a'); cv.rect(15, 52, 4, 2, '#3a3d44')
    cv.box(9, 56, 16, 16, t); cv.box(12, 58, 10, 4, ('#1a1c22', '#3a3d44', '#5a5e68', '#8a8e98'), outline=False); cv.hl(9, 66, 16, '#14161a')
    cv.box(5, 57, 4, 13, t); cv.box(25, 57, 4, 13, t)
    cv.box(11, 72, 5, 22, t); cv.box(18, 72, 5, 22, t); cv.hl(11, 80, 5, '#14161a'); cv.hl(18, 80, 5, '#14161a')
    cv.shadow(8, 94, 18, 3, .55)
    # daylight on the floor from both windows
    for j in range(60, 96):
        s = (j - 60) * .5
        for i in range(int(4 - 0), int(20 + s)): cv.P(i, j, '#ffffff', .07)
        for i in range(int(108 - s), 124): cv.P(i, j, '#ffffff', .07)
    tallplant(cv, 112, 132)
    cv.save(os.path.join(OUT, 'smith-3.png')); grow(cv, 134, cv.band).save(os.path.join(OUT, 'smith-3-160.png'))

# ---------------------------------------------------------------- 4 cozy olive study
def olive():
    cv = Canvas(W, H, 4)
    OL = ('#1e2416', '#3f4a33', '#5d6a4a', '#7a8a62')
    def ceil(c): c.rect(2, 0, W - 4, 6, '#e6dcc4'); c.hl(2, 4, W - 4, '#c9b99a'); c.hl(2, 5, W - 4, '#8a7a5e')
    def wall(c):
        c.rect(2, 6, W - 4, 51, OL[2])
        for x in range(4, W - 2, 4): c.vl(x, 6, 51, OL[1]); c.vl(x + 1, 6, 51, OL[3], .5)
    def floor(c): planks(c, ('#2a160a', '#7a4a26', '#8a5a30', '#b07a44'), seed=11)
    shell(cv, ceil, wall, floor, OL)
    # built-in shelves both sides
    for x in (3, 101):
        cv.box(x, 6, 24, 51, OL)
        cv.rect(x + 2, 8, 20, 47, '#2b3322')
        for r in range(4):
            y = 8 + r * 12
            books(cv, x + 3, y, 18, 9)
            cv.rect(x + 2, y + 9, 20, 2, '#9a6a3a'); cv.hl(x + 2, y + 9, 20, '#c08a50')
    # top shelf above the desk with vases + pothos
    cv.rect(27, 8, 74, 2, '#9a6a3a'); cv.hl(27, 8, 74, '#c08a50'); cv.hl(27, 10, 74, '#000000', .4)
    for (x, c) in ((32, CREAM), (88, CREAM)):
        cv.box(x, 3, 5, 5, c)
    pot(cv, 46, 4, trail=True); pot(cv, 74, 4, trail=True)
    # landscape painting in a gold frame + sconces
    cv.box(46, 13, 36, 22, GOLD)
    for j in range(15, 33):
        for i in range(48, 80):
            cv.P(i, j, (216, 192, 144) if j < 22 else ((138, 154, 82) if j < 28 else (106, 122, 58)))
    for i in range(48, 80):
        y = int(22 - 4 * math.sin((i - 48) / 6))
        for j in range(y, 26): cv.P(i, j, (154, 138, 106))
    for tx in (54, 72): [cv.hl(tx - j // 3, 18 + j, 1 + 2 * (j // 3), '#2a4a2a') for j in range(10)]
    cv.box(62, 26, 5, 3, CREAM, outline=False); cv.hl(61, 25, 7, '#c2563a')
    for sx in (38, 88):
        cv.vl(sx, 16, 6, GOLD[2]); cv.hl(sx, 16, 4, GOLD[2]); cv.ell(sx + 3, 21, 2.5, 3, '#ffc060'); cv.P(sx + 2, 19, '#fff0b0')
    # drawer unit with flowers + candle (left floor)
    cv.box(6, 64, 22, 26, OL)
    for k in range(3):
        cv.box(8, 66 + k * 8, 18, 6, OL, outline=False); cv.P(17, 69 + k * 8, GOLD[3]); cv.P(16, 69 + k * 8, GOLD[1])
    cv.rect(5, 62, 24, 2, '#a9753a'); cv.hl(5, 62, 24, '#d09a58'); cv.shadow(5, 91, 25, 3)
    cv.box(10, 54, 5, 8, CREAM)
    for (fx, fy) in ((9, 49), (12, 47), (15, 50), (11, 51), (14, 52), (16, 48)): cv.P(fx, fy, '#ffffff'); cv.P(fx + 1, fy, '#e8e0cc')
    for (fx, fy) in ((11, 52), (13, 50)): cv.vl(fx, fy, 3, LEAF[2])
    cv.rect(21, 57, 3, 5, CREAM[3]); cv.P(22, 56, '#ffb84a')
    # patterned rug + plant right
    cv.rect(20, 98, 88, 30, '#7a3a2a'); cv.rect(22, 100, 84, 26, '#c98a4a'); cv.rect(24, 102, 80, 22, '#7a3a2a')
    for j in range(104, 122, 3):
        for i in range(26 + (j % 2) * 3, 102, 6): cv.P(i, j, '#d8c8a0'); cv.P(i + 1, j + 1, '#2a4a5a')
    tallplant(cv, 106, 132)
    cv.save(os.path.join(OUT, 'smith-4.png')); grow(cv, 134, cv.band).save(os.path.join(OUT, 'smith-4-160.png'))

# ---------------------------------------------------------------- 5 homelab
def homelab():
    cv = Canvas(W, H, 5)
    BR = ('#1a1616', '#2e2828', '#3a3434', '#4a4242')
    def ceil(c): c.rect(2, 0, W - 4, 6, '#0e0e10'); [c.vl(x, 0, 6, '#2a2a30') for x in range(8, W, 16)]
    def wall(c):
        c.rect(2, 6, W - 4, 51, BR[0])
        for row, y in enumerate(range(6, 57, 4)):
            for x in range(2 + (row % 2) * 4, W - 2, 8):
                c.rect(x, y, 7, 3, BR[2] if (x + y) % 3 else BR[1]); c.hl(x, y, 7, BR[3])
    def floor(c):
        c.rect(2, 60, W - 4, 84, '#3a3c42')
        for _ in range(500): c.P(2 + c.rnd.randrange(W - 4), 60 + c.rnd.randrange(84), c.rnd.choice(['#2e3036', '#46484e']))
        for y in range(60, c.H, 21): c.hl(2, y, W - 4, '#2a2c30')
    shell(cv, ceil, wall, floor, ('#0e0e10', '#1a1a1e', '#26262c', '#3a3a42'))
    # pegboard with tools + cable coils, task lamp
    cv.box(4, 9, 26, 22, ('#0c0d10', '#16181c', '#1e2126', '#2c3038'))
    for j in range(11, 30, 3):
        for i in range(6, 29, 3): cv.P(i, j, '#0c0d10')
    for (x, y) in ((8, 13), (15, 12), (22, 13)):
        for a in range(0, 360, 20): cv.P(x + 3 * math.cos(math.radians(a)), y + 3 * math.sin(math.radians(a)), '#c9ccd4')
    for (x, c) in ((8, '#c9453a'), (13, '#e8c840'), (18, '#3a6aa8'), (23, '#c9453a')):
        cv.vl(x, 19, 7, STEEL[3]); cv.rect(x - 1, 25, 3, 3, c)
    cv.box(3, 3, 9, 3, ('#050506', '#0e0e10', '#1a1a1e', '#3a3a42')); cv.hl(4, 6, 7, '#ffe9a8')
    # HOMELAB sign
    cv.box(4, 35, 18, 18, ('#050506', '#0e1014', '#161a20', '#2a2f38'))
    cv.text(5, 37, 'HOME', '#e8ecf4')
    for k in range(4): cv.hl(6, 44 + k * 2, 8 + (k % 2) * 4, '#8a93a4')
    # shelf above desk with plant, NAS, lightbox
    cv.rect(30, 22, 64, 2, '#6a4a2a'); cv.hl(30, 22, 64, '#8a6a3a'); cv.hl(30, 24, 64, '#000000', .4)
    pot(cv, 33, 16)
    cv.box(70, 8, 22, 13, ('#8aa0c8', '#c8d4e8', '#eef2f8', '#ffffff'))
    cv.text(71, 9, 'BACK', '#15181d'); cv.text(71, 15, 'UPS ', '#15181d')
    cv.box(46, 15, 14, 7, ('#050506', '#0e1014', '#1a1d22', '#2a2f38'))
    for i in range(48, 58, 2): cv.vl(i, 16, 4, '#2a2f38')
    cv.P(57, 20, '#3a9aff')
    # two server racks (right), standing on the floor
    for rx in (98, 112):
        cv.box(rx, 6, 13, 88, ('#050506', '#0e1014', '#16191e', '#2a2f38'))
        y = 8
        while y < 90:
            hgt = cv.rnd.choice([2, 3, 3, 4])
            cv.rect(rx + 1, y, 11, hgt, '#1f242c'); cv.hl(rx + 1, y, 11, '#343a45')
            for k in range(cv.rnd.randint(1, 4)):
                cv.P(rx + 2 + k * 2, y + hgt // 2, cv.rnd.choice(['#3a9aff', '#3a9aff', '#ffb040', '#5af08a']))
            y += hgt + 1
        cv.shadow(rx - 1, 95, 15, 3, .55)
    for k, y in enumerate((30, 34, 38, 42)):                     # red patch cables
        for i in range(108, 116): cv.P(i, y + int(2 * math.sin((i - 108) / 2.5)) + k % 2, '#e03a3a')
    # tool cabinet + NAS + Edison bulb (left floor)
    cv.box(5, 70, 24, 22, STEEL)
    for k in range(3): cv.hl(6, 75 + k * 6, 22, STEEL[0]); cv.hl(13, 72 + k * 6, 8, STEEL[3])
    cv.box(7, 62, 14, 8, ('#050506', '#0e1014', '#1a1d22', '#2a2f38'))
    for i in range(9, 19, 3): cv.vl(i, 63, 5, '#2a2f38'); cv.P(i, 68, '#3a9aff')
    cv.vl(25, 58, 4, '#3a3a3a'); cv.ell(25, 65, 2, 3, '#ffb040'); cv.P(25, 64, '#fff0b0')
    cv.shadow(4, 93, 26, 3)
    # floor cables
    for i in range(20, 98): cv.P(i, 106 + int(2 * math.sin(i / 9)), '#e0c34a')
    for i in range(30, 112): cv.P(i, 112 + int(2 * math.sin(i / 7)), '#c9453a')
    cv.save(os.path.join(OUT, 'smith-5.png')); grow(cv, 134, cv.band).save(os.path.join(OUT, 'smith-5-160.png'))

# ---------------------------------------------------------------- 6 F1 fan
def f1():
    cv = Canvas(W, H, 6)
    BE = ('#8a7a62', '#b8aa90', '#cfc3ac', '#e2d8c4')
    T = ('#0e4a42', '#1a8a7a', '#27c8b0', '#7ff0dc')
    def ceil(c):
        c.rect(2, 0, W - 4, 6, '#e2dace'); c.hl(2, 5, W - 4, '#b8ae9c'); c.hl(20, 2, 88, '#15171a')
        for x in (30, 50, 78, 98): c.rect(x, 2, 3, 3, '#15171a')
    def wall(c):
        c.rect(2, 6, W - 4, 51, BE[2])
        for _ in range(220): c.P(2 + c.rnd.randrange(W - 4), 6 + c.rnd.randrange(51), c.rnd.choice([BE[1], BE[3]]), .45)
    def floor(c):
        for j in range(60, c.H):
            for i in range(2, W - 2):
                u = (i + (j // 3) * 3) % 12
                v = (i - (j // 3) * 3) % 12
                c.P(i, j, ['#c8ad80', '#d8bf92', '#b89a6e'][(u // 6 + (j // 3)) % 3] if u < 6 else ['#d2b88c', '#c0a276'][(v // 6) % 2])
                if u == 0 or v == 0: c.P(i, j, '#a08458')
    shell(cv, ceil, wall, floor, ('#5a4e3a', '#8a7a62', '#b8aa90', '#e2d8c4'))
    # wood slat column (left)
    for x in range(3, 11): cv.vl(x, 6, 51, ['#8a6a46', '#b99a72', '#a07e58'][x % 3])
    # light cones from the track spots
    for sx in (31, 51, 79, 99):
        for j in range(6, 40):
            s = (j - 6) * .45
            for i in range(int(sx + 1 - s), int(sx + 2 + s)): cv.P(i, j, '#fff6dc', .16 * (1 - (j - 6) / 34))
    # the wall car is the board's inline SVG (the user preferred it), drawn over this wall
    # dark credenza either side of the desk
    for (x, w) in ((3, 28), (97, 28)):
        cv.box(x, 44, w, 14, ('#08090a', '#16181c', '#23262b', '#34383f'))
        cv.rect(x + 3, 46, w // 2 - 4, 10, '#101215')
        cv.shadow(x - 1, 59, w + 2, 3)
    cv.ell(12, 38, 5, 2.5, '#e8e2d4'); cv.hl(8, 37, 9, '#f8f4ea'); cv.vl(12, 40, 4, '#8a8f9c'); cv.hl(9, 43, 7, '#6a6e78')       # mushroom lamp
    cv.rect(22, 50, 2, 4, GOLD[2]); cv.rect(21, 48, 4, 2, GOLD[3]); cv.hl(21, 54, 4, GOLD[1])                                   # trophy
    cv.box(104, 36, 4, 8, CREAM)
    for (bx2, by2, h2) in ((105, 26, 10), (103, 28, 8), (107, 27, 9)): cv.vl(bx2, by2, h2, '#6a5a46'); cv.P(bx2, by2, '#e8efe4'); cv.P(bx2 + 1, by2 + 2, '#e8efe4')
    cv.rect(114, 49, 3, 6, '#c9a45a'); cv.rect(118, 50, 4, 5, '#3a3d44')
    # striped rug with fringe
    for j in range(98, 130):
        cv.hl(16, j, 96, '#15171a' if (j // 2) % 2 else '#ebe6da')
    for j in range(98, 130, 2): cv.P(14, j, '#ebe6da'); cv.P(113, j, '#ebe6da')
    tallplant(cv, 110, 132)
    cv.save(os.path.join(OUT, 'smith-6.png')); grow(cv, 134, cv.band).save(os.path.join(OUT, 'smith-6-160.png'))

for fn in (hobbit, lofi, imperial, olive, homelab, f1):
    fn()
print('ok')
