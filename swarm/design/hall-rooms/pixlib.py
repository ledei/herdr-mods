"""Tiny stdlib pixel canvas shared by the room renderers (guild-office.py, smith-rooms.py)."""
import math, random, struct, zlib

class Canvas:
    def __init__(self, w, h, seed=7):
        self.W, self.H = w, h
        self.buf = [[(0, 0, 0, 0)] * w for _ in range(h)]
        self.rnd = random.Random(seed)

    def P(self, x, y, c, a=1.0):
        x, y = int(x), int(y)
        if not (0 <= x < self.W and 0 <= y < self.H): return
        r, g, b = hx(c) if isinstance(c, str) else c
        R, G, B, A = self.buf[y][x]
        if A == 0 or a >= 1:
            self.buf[y][x] = (r, g, b, 255) if a >= 1 else (r, g, b, int(255 * a)); return
        self.buf[y][x] = (int(R + (r - R) * a), int(G + (g - G) * a), int(B + (b - B) * a), 255)

    def rect(self, x, y, w, h, c, a=1.0):
        for j in range(int(y), int(y + h)):
            for i in range(int(x), int(x + w)): self.P(i, j, c, a)

    def hl(self, x, y, w, c, a=1.0): self.rect(x, y, w, 1, c, a)
    def vl(self, x, y, h, c, a=1.0): self.rect(x, y, 1, h, c, a)

    def box(self, x, y, w, h, ramp, outline=True):
        o, d, m, l = ramp
        self.rect(x, y, w, h, m)
        self.hl(x, y, w, l); self.vl(x, y, h, l)
        self.hl(x, y + h - 1, w, d); self.vl(x + w - 1, y, h, d)
        if outline:
            self.hl(x - 1, y - 1, w + 2, o); self.hl(x - 1, y + h, w + 2, o)
            self.vl(x - 1, y, h, o); self.vl(x + w, y, h, o)

    def disc(self, cx, cy, r, c, a=1.0):
        for j in range(int(cy - r), int(cy + r) + 1):
            for i in range(int(cx - r), int(cx + r) + 1):
                if (i - cx) ** 2 + (j - cy) ** 2 <= r * r: self.P(i, j, c, a)

    def ell(self, cx, cy, rx, ry, c, a=1.0):
        for j in range(int(cy - ry), int(cy + ry) + 1):
            for i in range(int(cx - rx), int(cx + rx) + 1):
                if ((i - cx) / rx) ** 2 + ((j - cy) / ry) ** 2 <= 1: self.P(i, j, c, a)

    def text(self, x, y, s, c):
        for n, ch in enumerate(s):
            for j, bits in enumerate(FONT.get(ch, FONT[' '])):
                for i, b in enumerate(bits):
                    if b == '1': self.P(x + n * 4 + i, y + j, c)

    def shadow(self, x, y, w, h=4, a=.45):
        for j in range(h):
            for i in range(x, x + w): self.P(i, y + j, '#000000', a - j * a / h)

    def save(self, path):
        raw = b''.join(b'\x00' + b''.join(struct.pack('BBBB', *px) for px in row) for row in self.buf)
        def chunk(t, d): return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
        png = (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', self.W, self.H, 8, 6, 0, 0, 0))
               + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))
        open(path, 'wb').write(png)

def hx(c):
    c = c.lstrip('#'); return tuple(int(c[i:i + 2], 16) for i in (0, 2, 4))

FONT = {
    ' ': ['000'] * 5,
    'A': ['010', '101', '111', '101', '101'], 'B': ['110', '101', '110', '101', '110'], 'C': ['111', '100', '100', '100', '111'],
    'E': ['111', '100', '110', '100', '111'], 'F': ['111', '100', '110', '100', '100'], 'G': ['111', '100', '101', '101', '111'],
    'H': ['101', '101', '111', '101', '101'], 'I': ['111', '010', '010', '010', '111'], 'K': ['101', '101', '110', '101', '101'],
    'L': ['100', '100', '100', '100', '111'], 'M': ['101', '111', '111', '101', '101'], 'N': ['110', '101', '101', '101', '101'],
    'O': ['111', '101', '101', '101', '111'], 'P': ['110', '101', '110', '100', '100'], 'R': ['110', '101', '110', '101', '101'],
    'S': ['111', '100', '111', '001', '111'], 'T': ['111', '010', '010', '010', '010'], 'U': ['101', '101', '101', '101', '111'],
    'V': ['101', '101', '101', '101', '010'], 'X': ['101', '101', '010', '101', '101'], 'Y': ['101', '101', '010', '010', '010'],
}

# shared ramps: (outline, dark, mid, light)
EBONY = ('#070504', '#0f0b08', '#1a140f', '#2c2219')
WOOD = ('#160b05', '#3a2010', '#5a3318', '#7e4a24')
WOODL = ('#1a0e06', '#5a3418', '#7e4a24', '#a8683a')
GOLD = ('#3a2608', '#7a5a1e', '#b08a3a', '#e8c878')
RED = ('#24060a', '#4a1018', '#6e1c26', '#9a3040')
CREAM = ('#6a5a40', '#b8a880', '#dcceaa', '#f4ead0')
STEEL = ('#141518', '#3a3d44', '#6a6e78', '#b8bcc6')
TERRA = ('#3a1a0c', '#7a3a1c', '#a8562c', '#d8804a')
LEAF = ('#0f2a14', '#1f4a24', '#3a7a32', '#6ab04a', '#9ad060')
NAVY = ('#0a0e1c', '#141c34', '#22305a', '#3a4c80')
BOOK = [('#4a1010', '#7a2020', '#a03a30'), ('#3a2410', '#6a4020', '#946030'), ('#1c3420', '#2e5634', '#4a7a4a'),
        ('#1a2240', '#2c3a68', '#4a5a90'), ('#6a5020', '#a8823a', '#d8b060'), ('#5a4a38', '#a89470', '#d8c8a0')]

def books(cv, x, y, w, h=10, ornaments=True):
    """One shelf row of book spines standing on y+h."""
    xx = x
    while xx < x + w - 1:
        if ornaments and cv.rnd.random() < .12 and xx < x + w - 6:
            k = cv.rnd.choice(['globe', 'vase'])
            if k == 'globe':
                cv.disc(xx + 2, y + h - 3, 2, '#7a9a6a'); cv.P(xx + 1, y + h - 4, '#b8d0a0'); cv.vl(xx + 2, y + h - 1, 1, GOLD[2])
            else:
                cv.rect(xx + 1, y + h - 5, 3, 5, CREAM[2]); cv.vl(xx + 1, y + h - 5, 5, CREAM[3]); cv.vl(xx + 3, y + h - 5, 5, CREAM[1])
            xx += 5; continue
        bw = cv.rnd.choice([2, 2, 3]); bh = cv.rnd.choice([h - 3, h - 2, h - 2, h - 1, h])
        d, m, l = cv.rnd.choice(BOOK)
        cv.rect(xx, y + h - bh, bw, bh, m); cv.vl(xx, y + h - bh, bh, l)
        if bw == 3: cv.vl(xx + 2, y + h - bh, bh, d)
        cv.hl(xx, y + h - bh, bw, d)
        if cv.rnd.random() < .6: cv.hl(xx, y + h - bh + 2, bw, GOLD[2])
        xx += bw

def pot(cv, x, y, size=1, trail=False):
    w = 7 * size
    cv.rect(x, y + 1, w, 5 * size, TERRA[2]); cv.vl(x, y + 1, 5 * size, TERRA[3]); cv.vl(x + w - 1, y + 1, 5 * size, TERRA[1])
    cv.hl(x - 1, y, w + 2, TERRA[3]); cv.hl(x - 1, y + 1, w + 2, TERRA[1]); cv.hl(x + 1, y + 5 * size, w - 2, TERRA[0])
    c = x + w / 2
    for (dx, dy, r, k) in [(-3, -3, 3, 1), (3, -3, 3, 1), (0, -5, 3, 1), (-2, -4, 2, 2), (2, -5, 2, 2), (0, -7, 2, 2), (-3, -5, 1, 3), (1, -7, 1, 3), (3, -4, 1, 4)]:
        cv.disc(c + dx * size, y + dy * size, r * size, LEAF[k])
    if trail: vine(cv, int(c - 3), y + 2, 10, -1); vine(cv, int(c + 3), y + 2, 14, 1)

def vine(cv, x, y, n, side):
    for k in range(n):
        cv.P(x + ((k // 3) % 2) * side, y + k, LEAF[1])
        if k % 3 == 1:
            cv.P(x + side + ((k // 3) % 2) * side, y + k, LEAF[3]); cv.P(x + side + ((k // 3) % 2) * side, y + k + 1, LEAF[2])

def tallplant(cv, x, y):
    """Floor plant in a big pot, base at y."""
    cv.rect(x, y - 8, 10, 8, TERRA[2]); cv.vl(x, y - 8, 8, TERRA[3]); cv.vl(x + 9, y - 8, 8, TERRA[1]); cv.hl(x - 1, y - 9, 12, TERRA[3]); cv.hl(x - 1, y - 8, 12, TERRA[1])
    for k, (dx, top) in enumerate([(1, 30), (3, 36), (5, 32), (7, 28), (9, 34), (4, 26)]):
        for j in range(y - top, y - 9):
            sway = int(1.5 * math.sin((j + k * 5) / 4))
            cv.P(x + dx + sway, j, LEAF[1 + (k % 3)])
            if (j + k) % 4 == 0: cv.P(x + dx + sway + (1 if k % 2 else -1), j, LEAF[3]); cv.P(x + dx + sway + (2 if k % 2 else -2), j + 1, LEAF[2])
    cv.shadow(x - 2, y, 14, 3)

# ---------------------------------------------------------------- Hall build helpers (not used by the canvas renders)
ROOM_H = 160   # every Hall room is one height (asked Dec 21)

def load_png(path):
    """Reads an 8-bit RGB or RGBA, non-interlaced PNG into a Canvas."""
    data = open(path, 'rb').read()
    pos, idat, w = 8, b'', 0
    while pos < len(data):
        n, = struct.unpack('>I', data[pos:pos + 4]); t = data[pos + 4:pos + 8]; d = data[pos + 8:pos + 8 + n]; pos += 12 + n
        if t == b'IHDR':
            w, h, depth, ctype, _, _, inter = struct.unpack('>IIBBBBB', d)
            assert depth == 8 and ctype in (2, 6) and not inter, path
            bpp = 4 if ctype == 6 else 3
        elif t == b'IDAT': idat += d
    raw = zlib.decompress(idat); stride = w * bpp
    cv = Canvas(w, h); prev = bytearray(stride); i = 0
    for y in range(h):
        f = raw[i]; line = bytearray(raw[i + 1:i + 1 + stride]); i += 1 + stride
        for x in range(stride):
            a = line[x - bpp] if x >= bpp else 0; b = prev[x]; c = prev[x - bpp] if x >= bpp else 0
            if f == 1: line[x] = (line[x] + a) & 255
            elif f == 2: line[x] = (line[x] + b) & 255
            elif f == 3: line[x] = (line[x] + (a + b) // 2) & 255
            elif f == 4:
                p = a + b - c; pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[x] = (line[x] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
        cv.buf[y] = [tuple(line[k:k + 4]) if bpp == 4 else tuple(line[k:k + 3]) + (255,) for k in range(0, stride, bpp)]
        prev = line
    return cv

def grow(cv, cut, floor=None, height=ROOM_H, seed=1):
    """The room made `height` tall without touching its look: rows above `cut` stay pixel for pixel, the rows from
    `cut` down (the front wall with its doorway) move to the bottom, and the new band between them is floor drawn by
    floor(canvas) on a fresh canvas of the new height (its own seed, so the room's random draws are unchanged).
    Without `floor` the band is transparent (a front layer)."""
    add = height - cv.H
    if add <= 0: return cv
    out = Canvas(cv.W, height, seed)
    if floor: floor(out)
    for y in range(cut): out.buf[y] = cv.buf[y][:]
    if not floor:
        for y in range(cut, cut + add): out.buf[y] = [(0, 0, 0, 0)] * cv.W
    for y in range(cut, cv.H): out.buf[y + add] = cv.buf[y][:]
    return out
