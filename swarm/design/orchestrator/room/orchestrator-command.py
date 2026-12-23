"""The orchestrator's room, version 4: gothic Victorian with a command wall. The desk stands against the back wall under
one large screen, the map table stands in the window light. Usage: python3 orchestrator-command.py <hall-rooms dir> [picture.png]"""
import math, os, sys
sys.dont_write_bytecode = True
sys.path.insert(0, sys.argv[1])
from pixlib import *
HERE = os.path.dirname(os.path.abspath(__file__)); W, H = 256, 160
save = lambda c, n: c.save(os.path.join(HERE, n))
WAL = ('#0c0605', '#24120d', '#3b2017', '#5c3626')        # black walnut
WALL = ('#0c0605', '#3a2015', '#54301f', '#7d4e33')       # walnut in the light
BRASS = ('#2e1f0a', '#6b4e1f', '#a07a35', '#d9b566')
IRON = ('#070608', '#15131a', '#25222c', '#454050')
OX = ('#1c060b', '#3d0f19', '#5b1926', '#82303c')
c = Canvas(W, H, 11)
def arch(cx, y0, half, rise, y1):
    """The pixels of a pointed window: two arcs meeting at the top."""
    for y in range(y0, y1):
        t = min(1, (y - y0 + .5) / rise); w = half * math.sin(math.pi / 2 * t) ** .8
        for x in range(math.ceil(cx - w), math.floor(cx + w) + 1): yield x, y

# ---------- ceiling: dark ribs meeting in small bosses ----------
c.rect(0, 0, W, 13, '#120a09')
for i in range(8):
    x = 16 + i * 32
    for k in range(17):
        y = 12 - int(11 * math.sin(math.pi / 2 * (1 - k / 16)) ** 1)
        for s in (-1, 1): c.P(x + s * k, 13 - y if y else 12, WAL[3]); c.P(x + s * k, 14 - y if y else 12, WAL[1])
    c.disc(x, 2, 1.5, BRASS[2])
c.hl(0, 12, W, WAL[3]); c.hl(0, 13, W, BRASS[1]); c.hl(0, 14, W, WAL[0])

# ---------- walls: oxblood damask, then carved panels with pointed arches ----------
c.rect(0, 15, W, 28, '#441420')
motif = ['...#...', '..###..', '.#.#.#.', '##.#.##', '.#####.', '..#.#..', '...#...']
for r, y in enumerate(range(15, 43, 8)):
    for x in range(-6 + (r % 2) * 7, W, 14):
        for j, line in enumerate(motif):
            for i, ch in enumerate(line):
                if ch == '#' and y + j < 43: c.P(x + i, y + j, '#5e2230')
        c.P(x + 3, y + 3, '#8a5a34')
c.hl(0, 42, W, BRASS[2]); c.hl(0, 43, W, BRASS[0])
c.rect(0, 44, W, 19, WAL[1]); c.hl(0, 44, W, WAL[3])
for x in range(6, W + 6, 12):
    for (i, j) in arch(x, 47, 4.4, 6, 61): c.P(i, j, WAL[0])
    for (i, j) in arch(x + .5, 49, 3.2, 5, 61): c.P(i, j, WAL[2])
    c.vl(x + 6, 46, 16, WAL[3])
c.hl(0, 61, W, WAL[3]); c.rect(0, 62, W, 2, WAL[0])

# ---------- floor: Victorian tiles, soft contrast ----------
for y in range(64, H):
    for x in range(W):
        u, v = x % 16, (y - 64) % 16; dark = (x // 16 + (y - 64) // 16) % 2
        col = '#332629' if dark else '#54433d'
        if u == 0 or v == 0: col = '#1e1517'
        elif u == 1 or v == 1: col = '#3f3034' if dark else '#665249'
        c.P(x, y, col)
        if min(u, 16 - u) + min(v, 16 - v) <= 3: c.P(x, y, '#6e2530' if min(u, 16 - u) + min(v, 16 - v) <= 2 else '#1e1517')
for _ in range(260): c.P(c.rnd.randrange(W), 64 + c.rnd.randrange(96), '#000000', .16)
for y in range(64, 84): c.hl(0, y, W, '#000000', .45 * (1 - (y - 64) / 20))

# ---------- three pointed windows, leaded, in daylight ----------
c.rect(152, 15, 80, 47, WAL[2]); c.vl(152, 15, 47, WAL[3]); c.vl(231, 15, 47, WAL[0])
GLASS = ['#b9d0cf', '#c6dad4', '#d6e2d2', '#e4e6cf']
for cx, y0, half in ((165, 20, 10), (192, 16, 12.5), (219, 20, 10)):
    for (x, y) in arch(cx, y0 - 1, half + 2, 16, 60): c.P(x, y, WAL[0])
    for (x, y) in arch(cx, y0, half + 1, 15, 60): c.P(x, y, '#7d7468')
    for (x, y) in arch(cx, y0 + 1, half, 14, 59):
        col = GLASS[min(3, (y - y0) // 10)]
        if y > 47 + 2 * math.sin(x / 5): col = '#8fa58c' if (x + y) % 5 else '#7c9580'
        if (x + y) % 7 == 0 or (x - y) % 7 == 0: col = '#6e8482' if y < 48 else '#5c7263'   # lead lines
        if y > 55: col = '#8a3038' if (x // 3) % 2 else '#b98a3c'                            # stained border
        c.P(x, y, col)
    r = 5 if half > 11 else 4; ry = y0 + 11                                                   # rose at the top
    c.disc(cx, ry, r, '#2a1a18'); c.disc(cx, ry, r - 1, '#a03440')
    for k in range(6): c.P(cx + (r - 2) * math.cos(k * 1.047) + .5, ry + (r - 2) * math.sin(k * 1.047) + .5, '#e0ac4c')
    c.disc(cx, ry, 1, '#3f7a70'); c.vl(cx, ry + r, 58 - ry - r + 1, '#2a1a18')
c.box(151, 59, 82, 3, WALL)
for x0, flip in ((147, False), (228, True)):                             # heavy velvet, tied back
    for k in range(9):
        for y in range(15, 63):
            pull = int(3 * math.sin(math.pi * min(1, max(0, (y - 24) / 34)))) if (k > 4) != flip else 0
            c.P(x0 + k + (pull if flip else -pull), y, (OX[1], OX[2], OX[3], OX[2], OX[0])[k % 5])
    c.hl(x0, 43, 9, BRASS[3]); c.hl(x0, 44, 9, BRASS[1])
c.rect(146, 13, 92, 5, OX[2]); c.hl(146, 13, 92, BRASS[2])
for x in range(146, 238):
    d = 2 + int(2.5 * abs(math.sin(math.pi * (x - 146) / 11.5))); c.vl(x, 18, d, OX[1 + (x % 3 == 0)]); c.P(x, 18 + d, BRASS[2] if x % 2 else BRASS[0])
for j in range(64, 104):
    for cx in (165, 192, 219):
        s = 9 + (j - 64) * .1; x0 = cx - (j - 64) * .25
        for i in range(int(x0 - s), int(x0 + s)): c.P(i, j, '#f0e2b8', .13 * (1 - (j - 64) / 40))

# ---------- iron chandelier ----------
c.vl(192, 0, 13, IRON[2]); c.vl(193, 0, 13, IRON[0])
for w, y in ((9, 12), (17, 19)):
    c.hl(192 - w, y, 2 * w + 1, IRON[3]); c.hl(192 - w, y + 1, 2 * w + 1, IRON[0])
    for x in range(192 - w, 193 + w, 17 if w > 9 else 9):
        c.vl(x, y - 3, 3, CREAM[3]); c.P(x, y - 4, '#ffb84a'); c.P(x, y - 5, '#ffe8a0'); c.P(x, y + 2, IRON[2])
for k in range(8): c.P(192 - 9 - k, 12 + k, IRON[2]); c.P(192 + 9 + k, 12 + k, IRON[2])
c.disc(192, 21, 1.6, IRON[2]); c.P(192, 24, BRASS[2])

# ---------- the command wall: one large screen in a carved frame, its picture drawn live by the hall ----------
c.shadow(20, 55, 92, 4, .5)
c.box(20, 17, 90, 38, WAL); c.box(22, 19, 86, 34, WALL, outline=False); c.rect(25, 21, 80, 30, '#070a0a'); c.rect(26, 22, 78, 28, '#0b1413')
for x in range(26, 104, 6): c.vl(x, 22, 28, '#10201d')
for y in range(22, 50, 5): c.hl(26, y, 78, '#10201d')
c.hl(25, 21, 80, BRASS[1]); c.hl(25, 51, 80, BRASS[2]); c.vl(24, 21, 31, BRASS[1]); c.vl(105, 21, 31, BRASS[2])
for x in (18, 110): c.rect(x, 15, 3, 41, WAL[3]); c.vl(x + 2, 15, 41, WAL[1]); c.P(x + 1, 13, BRASS[3]); c.hl(x, 14, 3, BRASS[2])
for k in range(12): c.hl(65 - k, 11 + k // 2, 2 * k + 1, WAL[3] if k % 3 == 0 else WAL[2])
c.disc(65, 15, 1.6, '#a03440'); c.P(64, 14, '#e08090')
for x in (30, 38, 46): c.P(x, 53, '#3fae78' if x < 46 else '#d9a850')
for y in range(52, 74): c.hl(24, y, 82, '#5fc9a0', .07 * (1 - (y - 52) / 22))                # the screen lights the wall under it

# ---------- the server cabinet, with the raven ----------
c.box(114, 25, 33, 41, WAL); c.hl(113, 24, 35, WALL[3]); c.hl(113, 23, 35, BRASS[1]); c.vl(116, 27, 37, WALL[2])
for x in (113, 146): c.rect(x, 19, 2, 5, WAL[3]); c.P(x, 18, BRASS[3])
c.rect(118, 27, 26, 36, '#060608')
for r in range(6):                                                      # six machines, each with vents, lights and a pull
    y = 28 + r * 6; c.rect(119, y, 24, 5, IRON[1]); c.hl(119, y, 24, IRON[3]); c.hl(119, y + 4, 24, IRON[0])
    for x in range(121, 132, 2): c.vl(x, y + 2, 2, '#050506')
    for q, col in enumerate((('#4fd08a', '#4fd08a', '#2a5a42'), ('#5aa8f0', '#4fd08a', '#4fd08a'), ('#4fd08a', '#e0a840', '#2a5a42'))[r % 3]): c.P(134 + q * 2, y + 2, col)
    c.vl(141, y + 1, 3, BRASS[2])
for y in range(27, 63): c.P(118 + (y - 27) // 3, y, '#ffffff', .10); c.P(119 + (y - 27) // 3, y, '#ffffff', .06)    # glass door
c.shadow(113, 67, 36, 4)
dx = -12; dy = -4
for (x, y, w) in ((142, 17, 3), (141, 18, 5), (140, 19, 7), (140, 20, 9), (141, 21, 9), (142, 22, 9), (143, 23, 5)): c.hl(x + dx, y + dy, w, '#0a0910')
c.P(143 + dx, 18 + dy, '#e8c878'); c.hl(138 + dx, 19 + dy, 3, '#8a7a50'); c.hl(143 + dx, 20 + dy, 4, '#4a4658'); c.hl(144 + dx, 21 + dy, 4, '#4a4658'); c.vl(144 + dx, 20, 3, BRASS[1]); c.vl(146 + dx, 20, 3, BRASS[1])
for k in range(30):                                                     # its cable runs along the floor to the desk
    y = 70 + round(2.2 * math.sin(k / 5)); c.P(106 + k, y, '#08070a'); c.P(106 + k, y - 1, '#4a4550')

# ---------- gas lamps on the wall ----------
for x in (9, 251):
    for r, a in ((9, .10), (6, .14), (4, .2)): c.disc(x, 29, r, '#ffb84a', a)
    c.vl(x, 32, 7, BRASS[2]); c.hl(x - 1, 38, 3, BRASS[1]); c.hl(x - 2, 32, 5, BRASS[3])
    c.rect(x - 2, 26, 5, 6, '#ffdf98'); c.rect(x - 1, 28, 3, 4, '#fff6d8'); c.hl(x - 1, 25, 3, '#e8b860')

# ---------- rugs: oxblood and black with old gold ----------
RX = 123
c.box(RX, 78, 114, 52, ('#0c0508', '#1a0c10', '#241116', '#331a20')); c.rect(RX + 6, 84, 102, 40, OX[2])
for (x, y, w, h) in ((RX + 2, 80, 110, 48), (RX + 6, 84, 102, 40)):
    c.hl(x, y, w, BRASS[2]); c.hl(x, y + h - 1, w, BRASS[2]); c.vl(x, y, h, BRASS[2]); c.vl(x + w - 1, y, h, BRASS[2])
for x in range(RX + 6, RX + 108, 6):
    for y in (82, 125): c.P(x, y, '#8a3a44'); c.P(x + 1, y, '#8a3a44')
for r, y in enumerate(range(86, 122, 8)):
    for x in range(RX + 8 + (r % 2) * 7, RX + 104, 14):
        for j, line in enumerate(motif):
            for i, ch in enumerate(line):
                if ch == '#' and y + j < 122 and x + i < RX + 107: c.P(x + i, y + j, '#7a2a36')
        if y + 3 < 122: c.P(x + 3, y + 3, BRASS[3])
for x in range(RX, RX + 114, 2): c.P(x, 130, '#d2c196'); c.P(x, 77, '#a8966e')
for (rx, ry, col) in ((40, 18, '#0c0508'), (39, 17, BRASS[2]), (37.5, 16, '#241116'), (32, 13.3, BRASS[1]), (31, 12.6, OX[2]), (18, 7.2, BRASS[2]), (16.8, 6.4, '#241116')): c.ell(64, 118, rx, ry, col)
for k in range(24):
    a = k * math.pi / 12; c.P(64 + 35 * math.cos(a), 118 + 14.6 * math.sin(a), BRASS[3])
for (x, y, w, h, a) in ((128, 98, 108, 14, .34), (131, 102, 104, 10, .3), (136, 98, 94, 8, .3)): c.ell(x + w / 2, y + h / 2, w / 2, h / 2, '#000000', a)
c.ell(66, 108, 45, 5, '#000000', .3); c.ell(65, 107, 43, 3.4, '#000000', .5); c.ell(64, 119, 13, 2, '#000000', .4)

# ---------- bookcases along both side walls, seen from above and from the room, with ferns and ivy ----------
SPINES = ['#7a2430', '#28466e', '#3d6a48', '#a8823c', '#5a3560', '#8a4a2a', '#c8b890', '#2f5a62', '#6a2a22', '#44505e']
LEAF = ('#12240f', '#23461f', '#3a6b30', '#5b9444', '#8fc365')
def case(left):
    X = (lambda i: i) if left else (lambda i: 255 - i)                   # i counts from the wall into the room
    for y in range(41, 117):
        for i in range(18): c.P(X(i), y, WAL[0])
        for i in range(0, 5): c.P(X(i), y, SHEEN_[3 if (y * 3 + i * 5) % 7 else 2])                     # the top board, with grain
        c.P(X(5), y, SHEEN_[4]); c.P(X(11), y, SHEEN_[2]); c.P(X(17), y, SHEEN_[1])
    y = 43
    while y < 115:                                                      # books on two shelves, spines towards the room
        for a, b in ((6, 10), (12, 16)):
            h = c.rnd.choice((2, 2, 3)); col = hx(c.rnd.choice(SPINES)); gap = c.rnd.random() < .08; deep = c.rnd.choice((0, 0, 1))
            for j in range(h):
                for i in range(a, b + 1 - deep):
                    if gap or y + j > 115: continue
                    k = (1.15 if j == 0 else .8 if j == h - 1 else 1) * (.62 if i == a else 1) * (.86 if a > 6 else 1); c.P(X(i), y + j, tuple(min(255, int(v * k)) for v in col))
                if not gap and j == 0 and h == 3: c.P(X(b - 1 - deep), y + 1, BRASS[3])
        y += 2 if c.rnd.random() < .5 else 3
    for y in (41, 60, 79, 98, 116):                                    # uprights between the bays
        for i in range(5, 18): c.P(X(i), y, SHEEN_[4]); c.P(X(i), y + 1, SHEEN_[2]); c.P(X(i), y + 2, '#000000', .45)
        c.P(X(16), y, BRASS[3])
    for i in range(18):                                                 # the end of the case, facing us
        for y in range(117, 139): c.P(X(i), y, WAL[0] if i in (0, 17) or y == 138 else SHEEN_[2] if (i * 7 + y) % 9 else SHEEN_[1])
        c.P(X(i), 117, SHEEN_[5]); c.P(X(i), 118, SHEEN_[3]); c.P(X(i), 119, BRASS[1]); c.P(X(i), 135, SHEEN_[3]); c.P(X(i), 136, SHEEN_[2])
    for (i, y) in arch(8.5, 122, 5, 6, 134): c.P(X(i), y, WAL[0])
    for (i, y) in arch(8.5, 123, 4, 5, 134): c.P(X(i), y, SHEEN_[1] if (i + y) % 5 else SHEEN_[2])
    c.disc(X(8), 128, 1, BRASS[2])
    for k in range(5):                                                  # its shadow on the floor
        for y in range(64, 139): c.P(X(18 + k), y, '#000000', .42 - k * .08)
    for i in range(18): c.P(X(i), 139, '#000000', .5); c.P(X(i), 140, '#000000', .28)
def fern(cx, cy, r, n=11):
    c.ell(cx + 1, cy + 2, r * .9, r * .45, '#000000', .35)
    for ring, tone in ((1, 1), (.78, 2), (.5, 3)):                      # fronds, darkest at the back
        for k in range(n):
            a = 2 * math.pi * k / n + ring * 2; L = r * ring
            for q in range(int(L * 2)):
                t = q / (L * 2); x = cx + math.cos(a) * L * t; y = cy + math.sin(a) * L * .6 * t - math.sin(math.pi * t) * 2.6 + t * t * 2
                c.P(x, y, LEAF[tone]); c.P(x, y - 1, LEAF[min(4, tone + 1)] if q % 2 else LEAF[tone])
def ivy(x, y, length, sway=1.0, seed=0):
    for k in range(length):
        u = x + sway * math.sin(k * .7 + seed); c.P(u, y + k, LEAF[1])
        if k % 2 == 0: side = -1 if (k // 2 + seed) % 2 else 1; c.P(u + side, y + k, LEAF[3]); c.P(u + side, y + k + 1, LEAF[2]); c.P(u + 2 * side, y + k, LEAF[2])
        if k % 5 == 2: c.P(u, y + k, LEAF[4])
SHEEN_ = ('#0c0605', '#2e1810', '#4a2a1b', '#6d422b', '#93603f', '#b98256')
case(True); case(False)
for (x, y, r) in ((5, 72, 7), (5, 108, 6), (250, 92, 6), (250, 124, 7)): fern(x, y - 17, r)
for (x, y, n, q) in ((3, 134, 13, 0), (7, 135, 8, 1), (252, 134, 14, 1), (247, 135, 7, 0), (14, 80, 9, 1), (241, 100, 9, 0)): ivy(x, y - 17, n, 1, q)
for side in (-1, 1):                                                    # ivy over the large screen
    for k in range(38):
        x = 65 + side * (6 + k); y = 16 + round(1.4 * math.sin(k * .5)) - (3 if k < 8 else 0) + (0 if k > 3 else -1)
        c.P(x, y, LEAF[2]); c.P(x, y - 1, LEAF[3] if k % 3 else LEAF[4]); c.P(x, y + 1, LEAF[1])
        if k % 4 == 1: c.P(x, y + 2, LEAF[2]); c.P(x + 1, y + 2, LEAF[3])
ivy(20, 16, 24, 1, 0); ivy(110, 16, 17, 1, 1)
for x in (10, 246): c.ell(x, 157, 9, 2, '#000000', .45)                    # under the plants in the corners
save(c, 'base.png')

# ---------- the command desk, 88 x 56: a deep carved walnut desk, two screens, both drawn live by the hall ----------
d = Canvas(88, 56, 3); DK = ('#0c0605', '#26130c', '#432517', '#653b26', '#8a5838', '#b27b50')
for y in range(18, 37):                                                 # the top: boards with grain, pores and a lit front
    for x in range(1, 87):
        n = math.sin(x * .16 + 2.4 * math.sin(y * .5)) + .6 * math.sin(x * .06 + y * 1.9)
        d.P(x, y, DK[4 if n > 1 else 2 if n < -.8 else 3])
        if (x + 3 * y + int(2 * math.sin(x * .3))) % 8 == 0: d.P(x, y, DK[1], .7)
        if (x * 3 + y * 7) % 23 == 0: d.P(x, y, DK[5], .6)
        if y < 23: d.P(x, y, '#000000', .5 - .1 * (y - 18))              # shade under the screens
for x in (12, 75): d.vl(x, 18, 18, DK[1]); d.vl(x + 1, 18, 18, DK[4])    # board joints
for (x, y) in ((5, 33), (82, 34), (9, 20)): d.hl(x - 1, y, 3, DK[1]); d.P(x, y, DK[0])
d.vl(0, 17, 21, DK[0]); d.vl(87, 17, 21, DK[0]); d.hl(1, 17, 86, DK[0]); d.vl(1, 18, 18, DK[5]); d.vl(86, 18, 18, DK[1])
d.hl(1, 35, 86, DK[5]); d.hl(1, 36, 86, DK[3]); d.hl(1, 37, 86, DK[1])     # a thick rounded edge
for x in range(1, 87):
    if x % 9 in (0, 1): d.P(x, 35, DK[4])
    d.P(x, 38, BRASS[3] if x % 3 else '#f4dc96'); d.P(x, 39, DK[0])
# the leather, let into the wood: shade at the back and left, light at the front, worn where the hands rest
d.rect(14, 23, 60, 11, '#5b1926')
for y in range(23, 34):
    for x in range(14, 74):
        r = d.rnd.random()
        if r < .2: d.P(x, y, '#3f0f1a', .7)
        elif r < .36: d.P(x, y, '#7c2a38', .7)
        if ((x - 24) / 9) ** 2 + ((y - 32) / 3) ** 2 < 1 or ((x - 66) / 7) ** 2 + ((y - 32) / 3) ** 2 < 1: d.P(x, y, '#a85a58', .3)
d.hl(14, 23, 60, '#1c060b'); d.vl(14, 23, 11, '#1c060b'); d.hl(15, 24, 58, BRASS[1]); d.hl(15, 33, 58, BRASS[2]); d.vl(15, 24, 10, BRASS[1]); d.vl(73, 23, 11, BRASS[2])
for x in range(17, 72, 4): d.P(x, 33, BRASS[3])
# the front: three deep drawers a side, panels, and turned posts
for y in range(40, 51):
    for x in range(1, 87):
        n = math.sin(x * .13 + math.sin(y * 1.1) * 1.6 + y * .9); d.P(x, y, DK[3 if n > .8 else 1 if n < -.7 else 2])
        if y < 44: d.P(x, y, '#000000', .6 - .14 * (y - 40))
d.hl(1, 50, 86, DK[4]); d.hl(1, 51, 86, BRASS[1]); d.hl(1, 52, 86, DK[0])
for x in (5, 19, 57, 71):                                               # drawers stand out from the frame
    d.rect(x, 42, 12, 7, DK[0]); d.rect(x + 1, 42, 10, 6, DK[3]); d.hl(x + 1, 42, 10, DK[5]); d.vl(x + 1, 42, 6, DK[4]); d.vl(x + 10, 43, 5, DK[1]); d.hl(x + 1, 47, 10, DK[1])
    for q in range(3, 9, 2): d.P(x + q, 44 + q % 3, DK[2])
    d.hl(x + 4, 44, 4, BRASS[3]); d.P(x + 4, 45, BRASS[2]); d.P(x + 7, 45, BRASS[2]); d.hl(x + 4, 46, 4, '#000000', .5)
d.rect(33, 40, 22, 11, '#0a0504'); d.hl(33, 40, 22, '#050202')            # the knee hole, dark and deep
for x in (32, 55): d.vl(x, 40, 11, DK[4]); d.vl(x + 1, 40, 11, DK[1])
for x in (2, 84): d.vl(x, 40, 11, DK[4]); d.vl(x + 1, 40, 11, DK[1])
for x in (3, 26, 55, 78):                                               # feet
    for k, w in enumerate((6, 7, 5)): d.hl(x, 53 + k, w, DK[2]); d.P(x, 53 + k, DK[4]); d.P(x + w - 1, 53 + k, DK[0])
# the two screens: thick frames, a lit upper edge, vents, and stands that cast a shadow on the wood
for x in (2, 45):
    d.rect(x + 9, 22, 25, 2, '#000000', .55); d.rect(x + 16, 24, 14, 1, '#000000', .3)
    d.rect(x, 0, 41, 17, '#09080b'); d.hl(x, 0, 41, BRASS[2]); d.vl(x, 0, 17, BRASS[1]); d.vl(x + 40, 0, 17, BRASS[0]); d.hl(x, 16, 41, BRASS[0])
    d.hl(x + 1, 1, 39, '#3a3640'); d.vl(x + 1, 1, 14, '#2a2730'); d.hl(x + 1, 14, 39, '#2a2730'); d.hl(x + 1, 15, 39, '#17151b')
    for i, k in ((x, 0), (x + 40, 0), (x, 16), (x + 40, 16)): d.P(i, k, BRASS[3])
    for q in range(5): d.P(x + 4 + q * 2, 15, '#4a4652')
    d.P(x + 36, 15, '#4fd08a'); d.rect(x + 2, 2, 37, 12, '#0d1512')
    d.rect(x + 17, 17, 7, 4, IRON[1]); d.vl(x + 17, 17, 4, IRON[3]); d.vl(x + 23, 17, 4, IRON[0])
    d.rect(x + 11, 20, 19, 3, IRON[0]); d.hl(x + 11, 20, 19, IRON[3]); d.hl(x + 12, 21, 17, IRON[2])
    for y in range(23, 33):                                             # screen light on the leather and wood
        for q in range(4 - (y - 23) // 4, 37 + (y - 23) // 4): d.P(x + q, y, '#7fd8b4', .10 * (1 - (y - 23) / 10))
d.vl(43, 1, 15, '#08070a'); d.vl(44, 1, 15, '#08070a')
# keyboard with single keys, on its own shadow
d.rect(27, 26, 35, 8, '#000000', .45); d.box(28, 25, 32, 7, ('#08080a', '#17151a', '#2a272e', '#4e4a54'))
for r, y in enumerate((26, 28)):
    for x in range(30, 58, 2): d.P(x, y, '#c0b08a' if (x + r) % 7 else '#d97757'); d.P(x, y + 1, '#5a4f3c')
d.hl(37, 30, 13, '#a8986f')
# mouse, papers, a mug, a small stack of books
d.rect(64, 28, 5, 5, '#000000', .4); d.rect(64, 27, 4, 5, '#cfc3a8'); d.hl(64, 27, 4, '#f0e8d0'); d.vl(67, 28, 4, '#8f8468'); d.vl(65, 27, 2, '#6a5e46')
d.rect(4, 29, 10, 5, '#000000', .4); d.rect(3, 28, 9, 5, '#b8a880'); d.rect(4, 27, 9, 5, '#e6d9b8'); d.hl(4, 27, 9, '#fff6dc')
for y in (29, 30): d.hl(6, y, 5 - (y == 30) * 2, '#7a6a4c')
d.rect(5, 22, 6, 5, '#000000', .4); d.rect(4, 21, 5, 5, '#8a3038'); d.vl(4, 21, 5, '#c05a5c'); d.hl(4, 21, 5, '#e0a8a0'); d.hl(5, 22, 3, '#2a120a'); d.P(9, 22, '#c05a5c'); d.P(10, 23, '#c05a5c'); d.P(9, 24, '#8a3038'); d.P(5, 19, '#ffffff', .25); d.P(7, 18, '#ffffff', .18)
# banker's lamp with its pool of light
for y in range(22, 36):
    for x in range(68, 87):
        q = ((x - 79) / 10) ** 2 + ((y - 31) / 5) ** 2
        if q < 1: d.P(x, y, '#ffcf70', .38 * (1 - q))
d.ell(80, 33, 5, 1.4, '#000000', .5); d.rect(76, 31, 7, 2, BRASS[1]); d.hl(76, 31, 7, BRASS[3]); d.vl(79, 26, 5, BRASS[3]); d.vl(80, 26, 5, BRASS[1])
for k in range(6):
    a, w = 76 - (k > 1), 8 + 2 * (k > 1); d.hl(a, 21 + k, w, ('#a4e0b8', '#5fb084', '#4f9a72', '#458a66', '#35704f', BRASS[2])[k]); d.P(a + w - 1, 21 + k, '#24503a' if k < 5 else BRASS[1]); d.P(a + 1, 21 + k, '#c4f0d0' if k < 4 else BRASS[3])
d.hl(76, 27, 8, '#fff0b8')
save(d, 'desk.png')

# ---------- the map table, 112 x 56, straight at the back so it stands flush under the windows: thick grained top, a map let down into it with real hills, a deep carved apron ----------
t = Canvas(112, 56, 5); CUT = 11
SHEEN = ('#0c0605', '#2e1810', '#4a2a1b', '#6d422b', '#93603f', '#b98256')
cut = lambda x: max(0, CUT - (x - 1), CUT - (110 - x))
for cx in (15, 96, 56):                                                # turned legs, round: light left, dark right
    big = 3 if cx == 56 else 1
    for k, w in enumerate((3, 2, 2, 3, 4, 4, 3, 2, 3, 5, 5)):
        w += big; y = 44 + k
        for x in range(-w, w + 1):
            v = (x + w) / (2 * w); t.P(cx + x, y, SHEEN[0] if x in (-w, w) else SHEEN[4 if .12 < v < .32 else 3 if v < .5 else 2 if v < .75 else 1])
        if k in (3, 8): t.hl(cx - w + 1, y, 2 * w - 1, BRASS[1]); t.P(cx - w // 2, y, BRASS[3])
        if k < 3: t.hl(cx - w, y, 2 * w + 1, '#000000', .55 - k * .15)      # shade under the table
for x in range(1, 111):
    e = cut(x); a, b = 1, 31 - e; side = x < CUT + 1; far = x > 110 - CUT
    for y in range(a, b + 1):                                           # the top: grain that follows the boards
        n = math.sin(x * .19 + 2.2 * math.sin(y * .55)) + .6 * math.sin(x * .07 + y * 1.7)
        t.P(x, y, SHEEN[4 if n > 1.05 else 2 if n < -.95 else 3])
    t.P(x, a - 1, SHEEN[0]); t.P(x, a, SHEEN[1]); t.P(x, a + 1, SHEEN[4])                         # lit back edge
    t.P(x, b - 2, SHEEN[4]); t.P(x, b - 1, SHEEN[2])                     # rounded front lip
    t.P(x, b, BRASS[3] if x % 3 else '#f4dc96'); t.P(x, b + 1, BRASS[0]); t.P(x, b + 2, SHEEN[0])
    for k in range(13):                                                 # apron: darkest right under the lip
        y = b + 3 + k; t.P(x, y, SHEEN[1] if side or far else SHEEN[2])
        if k < 4: t.P(x, y, '#000000', .55 - .13 * k)
        if far: t.P(x, y, '#000000', .3)
    t.P(x, b + 13, SHEEN[4]); t.P(x, b + 14, BRASS[1]); t.P(x, b + 15, SHEEN[0])
for y in range(0, 47 - CUT): t.P(0, y, SHEEN[0]); t.P(111, y, SHEEN[0])
for n in range(8):                                                      # carved niches: deep, dark inside, lit on the far edge
    x = 18 + n * 11
    for (i, j) in arch(x, 35, 4, 4.5, 43): t.P(i, j, SHEEN[0])
    for (i, j) in arch(x + .5, 36, 3, 4, 43): t.P(i, j, '#1c0d08')
    for y in range(38, 43): t.P(x + 4, y, SHEEN[4])
    t.P(x, 41, BRASS[3]); t.P(x, 42, BRASS[1]); t.P(x + 1, 41, BRASS[2])
for x in (12, 99):                                                     # corner posts where the table turns
    t.vl(x, 32, 14, SHEEN[4]); t.vl(x + 1, 32, 14, SHEEN[1])
SEA = ('#5d6a63', '#7d8878', '#939c88')
def land(x, y):
    e = 5 + 2 * math.sin(y / 3) + 1.5 * math.sin(y * 1.3) + max(0, y - 16); top = 1.5 + 1.2 * math.sin(x / 7) + math.sin(x / 2.3)
    return e < x < 100 - e and top < y < 22 - (1.2 + 1.1 * math.sin(x / 6 + 2))
high = lambda x, y: math.sin(x * .16 + 1) * math.cos(y * .3) + .3 * math.sin(x * .37 - y * .5)
for y in range(23):
    for x in range(100):
        X, Y = 6 + x, 4 + y; e = cut(X); up = 4; lo = 25 - e
        if not (up <= Y <= lo): continue
        if land(x, y):
            slope = high(x + 1, y + 1) - high(x - 1, y - 1)               # light from the upper left, so hills stand up
            col = '#ead9aa' if slope < -.4 else '#dfcb98' if slope < -.05 else '#d3bc86' if slope < .4 else '#c2a76e'
            if not land(x - 1, y) or not land(x, y - 1): col = '#f3e8c4'
            if not land(x + 1, y) or not land(x, y + 1): col = '#6a4826'
            t.P(X, Y, col)
        else:
            t.P(X, Y, SEA[2] if (x + y * 3) % 13 == 0 else SEA[1])
            if land(x - 1, y - 1) or land(x, y - 1) or land(x, y - 2): t.P(X, Y, SEA[0])         # the land's shadow on the sea
        d = min(Y - up, x if e == 0 else 9)
        if d < 3: t.P(X, Y, '#160a06', (.72, .42, .2)[max(0, d)])         # the map lies below the rim: shade at the back and left
        if Y == lo or x == 99: t.P(X, Y, '#e8c98a', .5)                   # and light on the near edge
for x in (38, 72):                                                      # old folds
    for y in range(6, 26): t.P(x, y, '#6a4826', .28); t.P(x + 1, y, '#fff4d0', .22)
for (x, y) in ((36, 7), (41, 9), (66, 7), (71, 9), (18, 14), (91, 13)): # mountains with a lit and a dark side
    for k in range(5): t.hl(x - k, y + k, k + 1, '#dcc48c'); t.hl(x + 1, y + k, k, '#7d6338'); t.P(x + k + 1, y + k, '#4e3a1e', .45)
    t.P(x, y, '#fffbe8')
for (x, y) in ((49, 8), (52, 10), (80, 8), (83, 10), (92, 18), (22, 19)): t.disc(x + 1, y + 1, 1.5, '#3c3a20', .5); t.disc(x, y, 1.5, '#5f6d3e'); t.P(x - 1, y - 1, '#96a468')
R = t.rnd
wood = lambda x, y: 1 <= x <= 110 and 1 < y < 29 - cut(x) and not (6 <= x <= 105 and 4 <= y <= 25 - cut(x))
for x in range(1, 111):                                                 # the frame: long pores, board joints, brass studs
    for y in range(2, 30):
        if wood(x, y):
            if (x * 5 + y * 17 + (x // 7) * 3) % 11 == 0: t.P(x, y, SHEEN[1], .55); t.P(x + 1, y, SHEEN[1], .4)
            if (x * 3 + y * 7) % 19 == 0: t.P(x, y, SHEEN[5], .5)
for x in (28, 56, 84):
    for y in (2, 3, 27, 28): t.P(x, y, SHEEN[0], .8); t.P(x + 1, y, SHEEN[5], .5)
for x in range(16, 98, 8):
    for y in (2, 28): t.P(x, y, BRASS[3]); t.P(x + 1, y, BRASS[1])
for (x, y) in ((24, 28), (74, 28), (90, 28), (45, 3), (84, 3)):          # knots
    t.hl(x - 1, y, 3, SHEEN[1]); t.P(x, y, SHEEN[0])
for k in range(8): t.P(1 + k, 20 + k, SHEEN[5], .7); t.P(110 - k, 20 + k, SHEEN[1], .7)             # mitred corners catch light and shade
for x in range(1, 111):                                                 # the front: upright grain, a carved cord, worn spots
    b = 31 - cut(x)
    for k in range(4, 13):
        y = b + 3 + k
        if t.buf[y][x][:3] in (hx(SHEEN[2]), hx(SHEEN[1])):
            n = math.sin(x * 2.1 + math.sin(y * .6)) + .5 * math.sin(x * .8)
            if n > .85: t.P(x, y, SHEEN[4], .6)
            elif n < -.8: t.P(x, y, SHEEN[0], .5)
    t.P(x, b + 13, SHEEN[5] if x % 4 == 0 else SHEEN[3] if x % 4 == 1 else SHEEN[1] if x % 4 == 2 else SHEEN[4])
for _ in range(26):
    x = R.randrange(14, 98); t.P(x, 31, '#8a6a2c')                      # brass rubbed dull in places
for (x, y) in ((2, 9), (107, 12), (3, 16), (108, 18)):                 # scratches
    t.P(x, y, SHEEN[5], .7); t.P(x + 1, y + 1, SHEEN[5], .5)
paper = lambda x, y: 0 < x < 99 and 0 < y < 21 - cut(6 + x)
for y in range(1, 22):                                                  # the map: fibres, stains, waves and a grid
    for x in range(1, 99):
        if not paper(x, y): continue
        X, Y = 6 + x, 4 + y
        if land(x, y):
            r = R.random()
            if r < .16: t.P(X, Y, '#7a5a2c', .42)
            elif r < .30: t.P(X, Y, '#a8854c', .4)
            elif r < .42: t.P(X, Y, '#fff6d8', .5)
        elif (x + 2 * (y % 2)) % 5 == 0 and y % 3 == 1: t.P(X, Y, '#b9c0aa'); t.P(X + 1, Y, SEA[0])
        if x % 14 == 0 or y == 11: t.P(X, Y, '#5a3a1c', .16)
for (cx, cy, r) in ((30, 15, 3.4), (69, 17, 2.8), (86, 9, 2.6)):         # tea rings
    for k in range(28):
        a = k * math.pi / 14; x, y = round(cx + r * 1.5 * math.cos(a)), round(cy + r * math.sin(a))
        if paper(x, y): t.P(6 + x, 4 + y, '#7a4a1c', .35)
for x in range(14, 86):                                                 # the road past every castle
    y = 17 + round(1.4 * math.sin(x / 8))
    if x % 4 < 2 and paper(x, y) and land(x, y): t.P(6 + x, 4 + y, '#8e2a30')
def on(x, y, col, al=1.0):                                              # draw on the map only, in map pixels
    if paper(x, y): t.P(6 + x, 4 + y, col, al)
for (x0, y0, w, h) in ((22, 14, 9, 4), (55, 13, 8, 4), (76, 15, 9, 4)):  # ploughed fields
    for y in range(h):
        for x in range(w): on(x0 + x + y // 2, y0 + y, '#8f7a3c' if (x + y) % 3 == 0 else '#c4a95c' if (x + y) % 3 == 1 else '#dcc684')
        on(x0 + w + y // 2, y0 + y, '#5e4a20')
for k in range(24):                                                     # a river from the hills to the sea, with a lit bank
    x = 47 + round(2.6 * math.sin(k / 3.2)); on(x - 1, k, '#f3e8c4', .8); on(x, k, '#56786f'); on(x + 1, k, '#7fa196'); on(x + 2, k, '#5a4422', .6)
for (x, y, h) in ((13, 9, 5), (34, 11, 6), (39, 13, 4), (52, 10, 5), (69, 12, 6), (74, 14, 4), (90, 11, 5), (17, 16, 3), (63, 17, 3)):      # ridges that stand up
    for k in range(h):
        for q in range(-k, k + 1): on(x + q, y + k, '#fff6da' if q == -k and k < 2 else '#e6d3a0' if q < 0 and (q + k) % 3 else '#c2a468' if q <= 0 else '#80643a' if (q + k) % 2 else '#66502c')
        on(x + k + 1, y + k, '#3a2a14', .75)
    for q in range(-h + 1, h + 3): on(x + q, y + h, '#3a2a14', .4 if q > 0 else .2)
for (x0, y0, n) in ((26, 19, 7), (43, 18, 4), (56, 19, 6), (82, 12, 6), (11, 13, 4), (86, 17, 3)):    # forests, tree by tree
    for k in range(n):
        x = x0 + k * 2 - (k % 3 == 1); y = y0 + (k * 5) % 3 - 1
        on(x + 1, y + 2, '#2c2a12', .6); on(x + 2, y + 1, '#2c2a12', .45)
        on(x, y - 1, '#93a75a'); on(x - 1, y, '#7a9048'); on(x, y, '#5d7338'); on(x + 1, y, '#3f5226'); on(x, y + 1, '#3a2a14')
for (x, y, run) in ((8, 5, 9), (60, 4, 8), (93, 7, 7), (30, 18, 6)):     # cracks in the old parchment
    for k in range(run):
        y += R.choice((0, 1, 0, -1)) if k % 2 else 0; on(x + k, y, '#4e3216', .8); on(x + k, y + 1, '#fff2cc', .5)
        if k == run // 2: on(x + k, y - 1, '#4e3216', .7); on(x + k + 1, y - 2, '#4e3216', .55)
for x in range(1, 111):                                                 # deep grain: dark pores with a lit edge under them
    for y in range(3, 30):
        if wood(x, y) and (x + 3 * y + int(2 * math.sin(x * .35))) % 7 == 0: t.P(x, y, SHEEN[1], .75); t.P(x, y + 1, SHEEN[5], .35)
# a brass compass, a quill and an ink pot near the front edge
for (x, y, r, col) in ((22, 26, 3, SHEEN[0]), (22, 25, 2.6, BRASS[2]), (22, 25, 1.6, '#e8dcc0')): t.ell(x, y, r * 1.25, r, col)
t.P(21, 24, BRASS[3]); t.P(22, 25, '#a02838'); t.P(23, 24, '#a02838'); t.P(21, 26, '#28304a')
t.box(88, 23, 5, 5, IRON); t.hl(89, 23, 3, '#1c2c5c'); t.P(89, 24, '#8a86a0')
for k in range(9): t.P(77 + k, 27 - k // 2, '#f2ead2'); t.P(77 + k, 28 - k // 2, '#000000', .4)
for k in range(4): t.P(81 + k, 24 - k // 2, '#d8ccb0'); t.P(82 + k, 23 - k // 2, '#b8a888')
for cx in (3, 108):                                                     # candle light on the wood
    for r, a in ((13, .07), (9, .09), (5, .13)):
        for y in range(56):
            for x in range(112):
                if (x - cx) ** 2 + ((y - 9) * 1.5) ** 2 < r * r and t.buf[y][x][3] and y < 32: t.P(x, y, '#ffc468', a)
save(t, 'table.png')

# ---------- iron candlestick, 6 x 14 ----------
k = Canvas(6, 14)
k.rect(2, 5, 2, 5, CREAM[3]); k.vl(3, 5, 5, CREAM[1]); k.hl(1, 10, 4, IRON[3]); k.vl(2, 11, 2, IRON[2]); k.vl(3, 11, 2, IRON[1]); k.hl(0, 13, 6, IRON[2])
k.P(2, 4, '#ffb84a'); k.P(3, 4, '#ffb84a'); k.vl(2, 1, 3, '#ffe08a'); k.vl(3, 2, 2, '#fff4c8')
save(k, 'candle.png')

if len(sys.argv) > 2:
    p = load_png(os.path.join(HERE, 'base.png')); F = '../orchestrator-castles/'
    for f, x, y in (('desk.png', 20, 54), ('../hall-house/keep/keep-furn-10.png', 52, 87), ('../hall-house/keep/keep-furn-0.png', 2, 127), ('../hall-house/keep/keep-furn-2.png', 238, 127), ('table.png', 126, 53), ('candle.png', 126, 47), ('candle.png', 232, 47), (F + 'working-1.png', 133, 38), (F + 'needs.png', 170, 38), (F + 'waiting.png', 207, 38)):
        q = load_png(os.path.join(HERE, f))
        for j in range(q.H):
            for i in range(q.W):
                if q.buf[j][i][3]: p.P(x + i, y + j, q.buf[j][i][:3], q.buf[j][i][3] / 255)
    big = Canvas(1024, 640)
    for y in range(640): big.buf[y] = [p.buf[y // 4][x // 4] for x in range(1024)]
    big.save(sys.argv[2])
