"""Archive studies: one room per reader or reviewer, 144 x 160 px (shown at 3x: 432 x 480,
a little bigger than a 128 x 144 smith room). After an old library: two storeys of book
cases with a railed gallery, an arched fan window at the back over a dark passage, a cream
vault with an iron chandelier, a herringbone parquet floor, and a reading desk with a lectern.
Each room is two layers: archive-<kind>.png (behind the agent) and archive-<kind>-front.png
(the desk and front props, in front of the agent)."""
import math, os, sys
sys.path.insert(0, os.path.dirname(__file__))
from pixlib import *

OUT = os.path.dirname(os.path.abspath(__file__))
W, H = 144, 160
VAULT = ('#5a5240', '#a89a7a', '#cfc2a0', '#e8dcbc')
CASE = ('#060403', '#140c08', '#22150d', '#3a2416')          # dark carved bookcases
OAK = ('#2a1606', '#6a3e18', '#8e5a26', '#b87e3c')           # amber oak cabinets (reference right side)
DESK = ('#0a0604', '#24140a', '#341e10', '#4e2e18')
FLOOR = ('#140a06', '#3a2414', '#4a2e1a', '#5e3c22')
IRON = ('#08080a', '#18181c', '#2a2a30', '#44444c')
BRASS = ('#3a2608', '#8a6420', '#c8a040', '#f0d888')
MARBLE = ('#6a665e', '#a8a49a', '#d4d0c4', '#f0ece2')
BRONZE = ('#14100c', '#2a221c', '#3e342a', '#5a4c3e')
GLASS = '#cfe0e8'
WIN = ('#e8e4d4', '#f6f2e4', '#ffffff')
RED = ('#3a0608', '#7a1018', '#a81c24')

def lib_books(cv, x, y, w, h):
    """Dense library spines: mostly browns, some blue and red, worn gilt bands."""
    xx = x
    pal = [('#2a160c', '#4a2a16', '#6a4022'), ('#3a2010', '#6a3c1c', '#8a5428'), ('#4a2c16', '#7a5030', '#a07048'),
           ('#1a2236', '#2a3654', '#43527a'), ('#3a0e0e', '#5e1a18', '#82302a'), ('#4a3c28', '#7a6648', '#a88e66')]
    wts = [5, 5, 4, 1, 1, 2]
    while xx < x + w:
        bw = min(cv.rnd.choice([1, 2, 2, 2, 3]), x + w - xx)
        bh = cv.rnd.choice([h - 2, h - 1, h - 1, h, h])
        d, m, l = cv.rnd.choices(pal, wts)[0]
        cv.rect(xx, y + h - bh, bw, bh, m); cv.vl(xx, y + h - bh, bh, l, .7)
        if bw == 3: cv.vl(xx + 2, y + h - bh, bh, d)
        if cv.rnd.random() < .5: cv.hl(xx, y + h - bh + 1, bw, BRASS[1], .8)
        if cv.rnd.random() < .3: cv.hl(xx, y + h - 2, bw, BRASS[1], .6)
        xx += bw
        if cv.rnd.random() < .05: xx += 1                       # a gap on the shelf

def bookcase(cv, x, y, w, h, row=8, carved=False):
    cv.box(x, y, w, h, CASE)
    for sy in range(y + 2, y + h - row + 1, row):
        cv.rect(x + 1, sy, w - 2, row - 1, '#050302')
        lib_books(cv, x + 2, sy, w - 4, row - 1)
        cv.hl(x + 1, sy + row - 1, w - 2, CASE[3])
    for px in range(x + 18, x + w - 4, 18):                     # uprights between bays
        cv.vl(px, y + 1, h - 2, CASE[2]); cv.vl(px + 1, y + 1, h - 2, CASE[0])
    if carved:                                                   # dark carved cresting
        for i in range(x, x + w, 3): cv.P(i, y - 2, CASE[2]); cv.P(i + 1, y - 3, CASE[3], .6)
        cv.hl(x - 1, y - 1, w + 2, CASE[3])

def shell(cv):
    cv.rect(0, 0, W, H, '#0a0806')
    # ---- cream vault with arched ribs and a lunette above the window
    cv.rect(2, 0, W - 4, 14, VAULT[2])
    for j in range(14):
        cv.hl(2, j, W - 4, VAULT[1], .5 * (1 - j / 14))
    for cx in (24, 120):
        for i in range(-22, 23):
            y = int(13 - 11 * math.cos(math.pi * i / 44))
            cv.P(cx + i, y, VAULT[0], .7); cv.P(cx + i, y + 1, VAULT[3], .6)
    for i in range(-18, 19):                                     # lunette over the fan window
        y = int(4 + 18 * (1 - math.sqrt(max(0, 1 - (i / 18) ** 2))))
        cv.P(72 + i, y, VAULT[1])
    # ---- side piers with tall narrow windows (upper storey, cool daylight)
    for x0 in (2, 128):
        cv.rect(x0, 0, 14, 40, VAULT[1]); cv.vl(x0 + (13 if x0 < 72 else 0), 0, 40, VAULT[0])
        wx = x0 + 4
        for j in range(4, 34):
            for i in range(wx, wx + 6):
                if j > 8 or (i - wx - 2.5) ** 2 + (j - 8) ** 2 <= 9:
                    cv.P(i, j, WIN[0] if j < 18 else '#c8ccc8')
        for j in range(8, 34, 4): cv.hl(wx, j, 6, '#6a6a60', .7)
        cv.vl(wx + 3, 5, 29, '#6a6a60', .8)
    # ---- upper storey book cases, left and right of the window
    bookcase(cv, 17, 14, 38, 24, carved=True)
    bookcase(cv, 89, 14, 38, 24, carved=True)
    # ---- the arched fan window at the back
    ax, aw, top, bot = 58, 28, 8, 44
    cx, sy, r = ax + aw / 2, top + 14, aw / 2
    cv.rect(ax - 3, top - 1, aw + 6, bot - top + 2, CASE[1])
    for j in range(top - 2, bot):
        for i in range(ax - 2, ax + aw + 2):
            if j >= sy or (i + .5 - cx) ** 2 + (j + .5 - sy) ** 2 <= (r + 2) ** 2: cv.P(i, j, CASE[2])
    for j in range(top, bot):
        for i in range(ax, ax + aw):
            if j >= sy or (i + .5 - cx) ** 2 + (j + .5 - sy) ** 2 <= r * r:
                d = math.hypot(i + .5 - cx, j + .5 - (sy + 8))
                cv.P(i, j, WIN[2] if d < 7 else WIN[1] if d < 14 else WIN[0])
    for a in range(0, 181, 30):                                  # fan glazing bars
        for k in range(int(r)):
            cv.P(cx + k * math.cos(math.radians(a)), sy - k * math.sin(math.radians(a)), '#3a3026')
    for k in range(int(r) + 1):
        th = math.pi * k / r
        cv.P(cx + 5 * math.cos(th), sy - 5 * math.sin(th), '#3a3026')
    cv.hl(ax, sy, aw, '#3a3026')
    for gx in range(ax + 4, ax + aw, 5): cv.vl(gx, sy, bot - sy, '#3a3026')
    for gy in range(sy + 5, bot, 5): cv.hl(ax, gy, aw, '#3a3026')
    # archive boxes on the gallery floor in front of the window
    for (bx, bw) in ((62, 7), (71, 6), (79, 5)):
        cv.box(bx, 38, bw, 5, ('#5a5448', '#a8a294', '#cac4b4', '#e4e0d4'), outline=False)
    # ---- gallery: deep cornice, railing with balusters
    cv.rect(2, 44, W - 4, 3, CASE[2]); cv.hl(2, 44, W - 4, CASE[3]); cv.hl(2, 47, W - 4, CASE[0])
    cv.hl(17, 37, 110, CASE[3]); cv.hl(17, 38, 110, CASE[1])
    for bx in range(18, 127, 3):
        if not (57 <= bx <= 87): cv.vl(bx, 39, 5, CASE[2]); cv.P(bx, 39, CASE[3])
    for bx in range(58, 87, 3): cv.vl(bx, 39, 5, CASE[0], .85)   # balusters against the light
    cv.hl(56, 37, 32, CASE[0])
    # ---- lower storey: book cases all round, dark passage in the middle
    bookcase(cv, 2, 48, 56, 32, row=8)
    bookcase(cv, 86, 48, 56, 32, row=8)
    cv.rect(58, 48, 28, 32, '#040302')
    cv.rect(60, 50, 24, 30, '#0a0806'); cv.vl(72, 50, 30, '#140e0a')
    for j in range(50, 80): cv.hl(60, j, 24, '#2a2014', .25 * (1 - (j - 50) / 30))   # spill from the window
    # carved scroll brackets on the cornice
    for bx in range(10, W - 6, 18):
        cv.P(bx, 47, CASE[3]); cv.P(bx + 1, 48, CASE[3]); cv.P(bx, 49, CASE[2])
    # ---- side walls: full-height cases seen edge-on
    for x0, d in ((2, 1), (W - 7, -1)):
        cv.rect(x0, 48, 5, 104, CASE[1]); cv.vl(x0 + (4 if d > 0 else 0), 48, 104, CASE[3])
        for j in range(52, 150, 6): cv.hl(x0, j, 5, CASE[0])
    # ---- herringbone parquet
    for y in range(80, 150):
        for x in range(7, W - 7):
            a, b = (x + y) // 4, (x - y) // 4
            o = (a + b) % 2
            c = FLOOR[2] if o else FLOOR[1]
            if (o == 0 and (x + y) % 4 == 0) or (o == 1 and (x - y) % 4 == 0): c = FLOOR[0]
            elif cv.rnd.random() < .06: c = FLOOR[3]
            cv.P(x, y, c)
    for y in range(80, 96): cv.hl(7, y, W - 14, '#000000', .45 * (1 - (y - 80) / 16))
    cv.hl(7, 80, W - 14, CASE[3])
    # light pool from the window on the floor
    for y in range(84, 140):
        for x in range(7, W - 7):
            u = (x - 72 - (y - 84) * .35) / (16 + (y - 84) * .25)
            if abs(u) < 1: cv.P(x, y, '#c8a070', .16 * (1 - abs(u)) * (1 - (y - 84) / 56))
    # front wall with doorway
    cv.rect(0, 150, 58, 10, '#0a0806'); cv.rect(86, 150, 58, 10, '#0a0806')
    cv.hl(0, 150, 58, CASE[3]); cv.hl(86, 150, 58, CASE[3])

def chandelier(cv):
    cv.vl(72, 0, 9, IRON[1])
    cv.disc(72, 12, 3, IRON[2]); cv.P(71, 11, IRON[3]); cv.vl(72, 15, 3, IRON[1]); cv.P(72, 18, IRON[0])
    for dx, ly in ((-10, 14), (-6, 17), (6, 17), (10, 14)):
        for k in range(abs(dx)):
            t = k / abs(dx)
            cv.P(72 + (k if dx > 0 else -k), 13 + int(3 * math.sin(math.pi * t)) - (1 if t > .8 else 0), IRON[2])
        lx = 72 + dx
        cv.rect(lx - 1, ly - 3, 3, 4, '#e8e4d4'); cv.P(lx - 1, ly - 3, '#ffffff'); cv.P(lx, ly + 1, '#c8c0a8')
        cv.hl(lx - 1, ly - 4, 3, IRON[2])

def push(cv, dy):
    """Move everything drawn so far down by dy (the desk sits forward of where it is drawn)."""
    cv.buf = [[(0, 0, 0, 0)] * cv.W for _ in range(dy)] + cv.buf[:cv.H - dy]

def stanchion(cv, x, y):
    cv.vl(x, y - 14, 14, BRASS[2]); cv.vl(x + 1, y - 14, 14, BRASS[1]); cv.P(x, y - 15, BRASS[3]); cv.P(x + 1, y - 15, BRASS[2])
    cv.hl(x - 2, y, 6, BRASS[1]); cv.hl(x - 1, y - 1, 4, BRASS[2]); cv.shadow(x - 3, y + 1, 8, 2)

def rope(cv, x0, x1, y):
    for x in range(x0, x1 + 1):
        t = (x - x0) / max(1, x1 - x0)
        yy = y + int(4 * math.sin(math.pi * t))
        cv.P(x, yy, RED[2]); cv.P(x, yy + 1, RED[1])

def bust(cv, x, y, ramp):
    """Head and shoulders on a socle, base at y."""
    o, d, m, l = ramp
    cv.rect(x - 2, y - 3, 5, 3, m); cv.hl(x - 3, y - 1, 7, d); cv.hl(x - 2, y - 3, 5, l)
    cv.ell(x, y - 6, 5, 3, m); cv.hl(x - 4, y - 7, 8, l, .6)
    cv.rect(x - 1, y - 10, 3, 2, d)
    cv.ell(x, y - 13, 3, 4, m); cv.P(x - 1, y - 15, l); cv.P(x - 2, y - 13, l); cv.P(x + 2, y - 12, d); cv.P(x + 1, y - 11, d)

def cabinet(cv, x, y, w, h):
    cv.box(x, y, w, h, OAK)
    cv.hl(x - 1, y, w + 2, OAK[3]); cv.hl(x - 1, y + 1, w + 2, OAK[1])
    for k, px in enumerate(range(x + 2, x + w - 4, (w - 4) // 2)):
        cv.rect(px, y + 4, (w - 4) // 2 - 2, h - 7, '#140a04')
        cv.vl(px + 1, y + 5, h - 9, GLASS, .15)
        lib_books(cv, px + 1, y + h - 9, (w - 4) // 2 - 4, 5)
    cv.shadow(x - 1, y + h + 1, w + 2, 3)

def desk_front(cv):
    """The reading desk: top 96..100, front panel to 120."""
    cv.ell(72, 121, 46, 3, '#000000', .5)
    cv.box(28, 96, 88, 4, DESK); cv.hl(28, 96, 88, DESK[3]); cv.hl(28, 97, 88, '#6a4428', .5)
    cv.rect(29, 100, 86, 20, DESK[1]); cv.hl(29, 100, 86, DESK[0]); cv.vl(28, 100, 20, DESK[0]); cv.vl(115, 100, 20, DESK[0])
    for px in range(32, 112, 20):
        cv.rect(px, 103, 16, 14, DESK[2]); cv.hl(px, 103, 16, DESK[0]); cv.vl(px, 103, 14, DESK[0])
        cv.hl(px + 1, 116, 15, DESK[3], .6); cv.vl(px + 15, 104, 13, DESK[3], .6)
    cv.hl(28, 120, 88, DESK[0])

def lectern_folio(cv, x, y):
    """A slanted lectern on the desk with a large open folio (bottom edge at y)."""
    cv.rect(x + 2, y - 1, 26, 2, DESK[2]); cv.hl(x + 2, y - 1, 26, DESK[3])
    for j in range(10):                                          # slanted board
        cv.hl(x + 1 + j // 3, y - 2 - j, 28 - j // 3 * 2, DESK[1] if j < 2 else DESK[2])
    for j in range(11):                                          # pages, gently curved
        cv.hl(x + 2 + j // 4, y - 3 - j, 12, MARBLE[3] if j > 2 else MARBLE[2])
        cv.hl(x + 15, y - 3 - j, 12 - j // 4, MARBLE[3] if j > 2 else MARBLE[2])
    cv.vl(x + 14, y - 14, 12, MARBLE[0])
    for j in range(5, 12, 2):                                    # lines of text and a plate
        cv.hl(x + 4, y - j, 8, '#8a8070', .6); cv.hl(x + 17, y - j, 7, '#8a8070', .6)
    cv.rect(x + 18, y - 13, 5, 3, '#7a6a50', .7)
    cv.hl(x + 1, y - 14, 13, MARBLE[1]); cv.hl(x + 15, y - 14, 12, MARBLE[1])

def book_stack(cv, x, y):
    for k, (w, c) in enumerate(((12, ('#2a160c', '#4a2a16', '#6a4022')), (11, ('#3a0e0e', '#5e1a18', '#82302a')), (12, ('#4a3c28', '#7a6648', '#a88e66')))):
        yy = y - 3 * (k + 1)
        cv.rect(x + (k % 2), yy, w, 3, c[1]); cv.hl(x + (k % 2), yy, w, c[2]); cv.vl(x + (k % 2) + w - 1, yy, 3, MARBLE[2])

def reader():
    cv = Canvas(W, H, 21); shell(cv); chandelier(cv)
    # right: amber oak cabinet with a marble bust; left: card catalogue with brass pulls
    cabinet(cv, 100, 70, 34, 22); bust(cv, 117, 70, MARBLE)
    cv.box(10, 72, 22, 20, OAK)
    for r in range(4):
        for c in range(3):
            cv.rect(12 + c * 7, 74 + r * 4, 6, 3, OAK[1]); cv.P(14 + c * 7, 75 + r * 4, BRASS[3]); cv.P(15 + c * 7, 75 + r * 4, BRASS[2])
    cv.shadow(9, 93, 24, 3)
    cv.box(12, 66, 8, 6, ('#5a5448', '#a8a294', '#cac4b4', '#e4e0d4'))   # archive box on top
    cv.save(os.path.join(OUT, 'archive-reader.png'))
    f = Canvas(W, H, 22); desk_front(f); lectern_folio(f, 32, 96)
    book_stack(f, 96, 96); f.rect(84, 94, 8, 2, MARBLE[3]); f.hl(84, 94, 8, '#8a8070', .5)   # a loose sheet
    push(f, 10)
    stanchion(f, 104, 146); stanchion(f, 128, 146); rope(f, 106, 128, 133)
    f.save(os.path.join(OUT, 'archive-reader-front.png'))

def reviewer():
    cv = Canvas(W, H, 31); shell(cv); chandelier(cv)
    # left: oak cabinet with a bronze bust; right: two busts on a tall plinth cabinet
    cabinet(cv, 10, 70, 34, 22); bust(cv, 26, 70, BRONZE)
    cv.box(108, 66, 24, 26, OAK); cv.rect(110, 70, 20, 19, '#140a04'); lib_books(cv, 111, 82, 18, 6)
    bust(cv, 115, 66, BRONZE); bust(cv, 125, 66, MARBLE)
    cv.shadow(107, 93, 26, 3)
    cv.save(os.path.join(OUT, 'archive-reviewer.png'))
    f = Canvas(W, H, 32); desk_front(f)
    # glass display case on the desk's right with proofs marked in red
    f.box(84, 84, 28, 12, ('#2a2420', '#5a5248', '#8a8478', '#b8b2a6'))
    f.rect(85, 85, 26, 10, '#18120c')
    for k, px in enumerate((86, 94, 102)):
        f.rect(px, 87, 7, 7, MARBLE[3]); [f.hl(px + 1, 88 + j * 2, 5, '#8a8070', .6) for j in range(3)]
        f.hl(px + 2, 89 + (k % 2) * 2, 3, RED[2]); f.P(px + 5, 92, RED[2])
    f.rect(85, 85, 26, 2, GLASS, .25); f.vl(86, 85, 9, GLASS, .3)
    # proof sheets, red pencil, magnifier, a red wax seal
    for k in range(3): f.rect(38 + k * 2, 90 + k, 16, 6, MARBLE[3 - (k % 2)]); f.hl(38 + k * 2, 90 + k, 16, MARBLE[1])
    for j in range(3): f.hl(43, 92 + j * 1 + 2, 10, '#8a8070', .6)
    f.hl(46, 93, 6, RED[2]); f.P(52, 94, RED[2])
    f.hl(58, 94, 8, RED[2]); f.P(66, 94, '#3a2010')
    f.disc(32, 92, 3, BRASS[2]); f.disc(32, 92, 2, GLASS); f.P(31, 91, '#ffffff'); f.hl(34, 94, 4, DESK[3]); f.hl(35, 95, 3, DESK[2])
    f.disc(76, 94, 2, RED[2]); f.P(75, 93, '#d84a4a')
    push(f, 10)
    stanchion(f, 16, 146); stanchion(f, 40, 146); rope(f, 18, 40, 133)
    f.save(os.path.join(OUT, 'archive-reviewer-front.png'))

reader(); reviewer()
