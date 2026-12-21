"""Warden's Watch: one high-tech lab per verifier, 144 x 160 px (432 x 480 at 3x, the size of an
Archive study). Cool white and steel with cyan light: a glass wall with a holographic model on
the left, a big wall display over white cabinets with lit sample shelves, LED strips and spots in
a dark slatted ceiling, a glossy floor with light traces, an instrument counter with a robot arm
on the right, and a glass lab table with a lit edge that the warden stands behind.
Two layers: warden-lab.png (behind the agent) and warden-lab-front.png (in front)."""
import math, os, sys
sys.path.insert(0, os.path.dirname(__file__))
from pixlib import *

OUT = os.path.dirname(os.path.abspath(__file__))
W, H = 144, 160
WHITE = ('#5a6672', '#a8b4c0', '#d0d8e0', '#eef2f6')
STEELD = ('#0c1016', '#1e2630', '#2c3642', '#44505e')
CEIL = ('#06080c', '#10141a', '#1a2028', '#262e38')
FLOORC = ('#4a5664', '#7a8896', '#8e9caa', '#b4c0cc')
CYAN = ('#0a4a5a', '#1aa0c0', '#4ad8f0', '#c0f6ff')
GREEN = '#6af0a0'
AMBER = '#f0b04a'
GLASSC = '#9ad8ec'

def push(cv, dy):
    cv.buf = [[(0, 0, 0, 0)] * cv.W for _ in range(dy)] + cv.buf[:cv.H - dy]

def back():
    cv = Canvas(W, H, 41)
    cv.rect(0, 0, W, H, '#05070a')
    # ---- dark slatted ceiling, two LED strips, spots
    cv.rect(2, 0, W - 4, 14, CEIL[1])
    for x in range(4, W - 2, 4): cv.vl(x, 0, 14, CEIL[0])
    for y in (4, 9): cv.hl(2, y, W - 4, CEIL[2])
    for (x0, x1, y) in ((10, 70, 2), (84, 134, 7)):
        cv.hl(x0, y, x1 - x0, CYAN[3]); cv.hl(x0, y + 1, x1 - x0, CYAN[2], .8)
    for x in range(14, W - 10, 18): cv.P(x, 12, '#ffffff'); cv.P(x + 1, 12, '#dfefff')
    cv.hl(2, 14, W - 4, STEELD[3])
    # ---- back wall: pale panels
    cv.rect(2, 15, W - 4, 65, WHITE[2])
    for x in range(2, W - 2, 16): cv.vl(x, 15, 65, WHITE[1], .6)
    for j in range(15, 80): cv.hl(2, j, W - 4, '#0a1a2a', .25 * (j - 15) / 65)
    # ---- big wall display with charts
    dx, dy, dw, dh = 42, 18, 60, 22
    cv.box(dx, dy, dw, dh, STEELD)
    cv.rect(dx + 1, dy + 1, dw - 2, dh - 2, '#041018')
    cv.vl(dx + dw // 2, dy + 1, dh - 2, STEELD[2])
    for i in range(dx + 3, dx + dw // 2 - 2):                    # line chart, left half
        y = dy + 12 + int(5 * math.sin(i / 3.0) * math.cos(i / 7.0))
        cv.P(i, y, CYAN[2]); cv.P(i, y + 1, CYAN[1], .5)
    for k, i in enumerate(range(dx + 33, dx + dw - 3, 3)):      # bars, right half
        hgt = [5, 8, 4, 10, 7, 12, 6, 9, 11][k % 9]
        cv.rect(i, dy + dh - 3 - hgt, 2, hgt, GREEN if k % 4 else AMBER)
    cv.hl(dx + 3, dy + 3, 12, CYAN[1]); cv.hl(dx + 33, dy + 3, 9, CYAN[1])
    cv.disc(dx + 24, dy + 6, 2, CYAN[1]); cv.P(dx + 24, dy + 6, CYAN[3])
    # ---- white cabinet wall with lit sample shelves
    cx0, cw = 30, 84
    cv.box(cx0, 44, cw, 36, WHITE)
    cv.rect(cx0 + 3, 47, cw - 6, 20, '#0a1a24')
    for sy in (52, 58, 64):
        cv.hl(cx0 + 3, sy, cw - 6, CYAN[2]); cv.hl(cx0 + 3, sy - 1, cw - 6, CYAN[1], .5)
        x = cx0 + 5
        while x < cx0 + cw - 6:
            k = cv.rnd.random()
            if k < .5:                                           # vial
                cv.vl(x, sy - 4, 4, GLASSC); cv.P(x, sy - 5, WHITE[3]); x += 2
            elif k < .75:                                        # flask
                cv.vl(x + 1, sy - 5, 2, GLASSC); cv.rect(x, sy - 3, 3, 3, CYAN[2]); x += 4
            else: x += 2
    for gx in range(cx0 + 3, cx0 + cw - 3, 26): cv.vl(gx, 47, 20, WHITE[3], .5)   # glass doors
    cv.rect(cx0 + 1, 67, cw - 2, 2, WHITE[3])                     # worktop
    for k, px in enumerate(range(cx0 + 2, cx0 + cw - 2, 20)):
        cv.rect(px, 70, 19, 9, WHITE[2]); cv.hl(px, 70, 19, WHITE[3]); cv.vl(px + 18, 70, 9, WHITE[1])
        cv.hl(px + 6, 73, 7, WHITE[0])
    # small instruments on the worktop
    cv.box(36, 61, 10, 6, WHITE); cv.rect(38, 62, 5, 3, '#0a2030'); cv.P(44, 63, GREEN)
    cv.box(96, 60, 12, 7, WHITE); cv.disc(100, 63, 2, STEELD[2]); cv.P(105, 62, AMBER)
    # ---- left: a faint holographic chart on the wall, and a white counter (drawn after the floor)
    cv.rect(2, 15, 26, 65, WHITE[1]); cv.vl(27, 15, 65, WHITE[0], .6)
    for j in range(15, 80): cv.hl(2, j, 26, '#0a1a2a', .25 * (j - 15) / 65)
    cv.rect(5, 22, 19, 14, CYAN[1], .12); cv.hl(5, 22, 19, CYAN[2], .5); cv.hl(5, 35, 19, CYAN[2], .5)
    for i in range(6, 23): cv.P(i, 31 - int(3 * math.sin(i / 2.2)), CYAN[2], .7)
    for k, i in enumerate(range(7, 22, 3)): cv.vl(i, 33 - k % 3, 1 + k % 3, CYAN[3], .6)
    # ---- right: instrument counter along the wall, robot arm
    cv.rect(118, 15, 24, 65, WHITE[1])
    cv.box(118, 26, 22, 16, STEELD); cv.rect(120, 28, 18, 12, '#041018')
    for j in range(30, 39, 2): cv.hl(121, j, cv.rnd.choice([8, 12, 15]), CYAN[1])
    # ---- glossy floor with light traces and reflections
    for y in range(80, 150):
        t = (y - 80) / 70
        cv.hl(2, y, W - 4, FLOORC[2] if y % 12 else FLOORC[1])
        cv.hl(2, y, W - 4, '#0a1420', .35 * (1 - t))
    for x in range(8, W - 2, 18): cv.vl(x, 80, 70, FLOORC[1], .5)
    for y in range(82, 112): cv.hl(44, y, 56, '#ffffff', .08 * (1 - (y - 82) / 30))   # display reflection
    for (x0, y0, x1, y1) in ((26, 120, 60, 104), (60, 104, 96, 112), (96, 112, 140, 98), (40, 148, 72, 132), (72, 132, 128, 146)):
        n = max(abs(x1 - x0), abs(y1 - y0))
        for k in range(n):
            cv.P(x0 + (x1 - x0) * k / n, y0 + (y1 - y0) * k / n, CYAN[2], .8)
        cv.P(x1, y1, CYAN[3]); cv.P(x1 + 1, y1, CYAN[3], .6)
    cv.hl(2, 80, W - 4, STEELD[3])
    # left counter with a round-door instrument, bottles and a sample tray
    cv.box(2, 70, 26, 44, WHITE); cv.rect(2, 70, 26, 3, WHITE[3])
    for j in (80, 96): cv.hl(3, j, 24, WHITE[1]); cv.hl(9, j + 4, 8, WHITE[0])
    cv.box(4, 52, 20, 18, WHITE); cv.rect(6, 54, 16, 3, STEELD[2]); cv.P(20, 55, GREEN); cv.P(18, 55, CYAN[2])
    cv.disc(14, 63, 5, STEELD[2]); cv.disc(14, 63, 4, '#0a2030'); cv.disc(14, 63, 2, CYAN[1], .6); cv.P(12, 61, '#ffffff')
    cv.vl(24, 56, 10, STEELD[3])
    for (x, h, c) in ((5, 5, GLASSC), (8, 4, '#f0f4f8'), (25, 6, GLASSC)):
        cv.rect(x, 70 - h, 2, h, c); cv.P(x, 70 - h - 1, WHITE[3])
    cv.shadow(1, 115, 28, 3)
    # instrument counter (after the floor so it stands on it)
    cv.box(116, 74, 26, 40, WHITE); cv.rect(116, 74, 26, 3, WHITE[3])
    for j in (82, 96): cv.hl(118, j, 22, WHITE[1]); cv.hl(125, j + 4, 8, WHITE[0])
    cv.box(120, 62, 14, 12, WHITE); cv.rect(122, 64, 6, 4, '#0a2030'); cv.P(131, 65, GREEN); cv.P(131, 67, CYAN[2])
    cv.shadow(115, 115, 28, 3)
    # stool by the cabinets
    cv.ell(108, 90, 5, 1.5, STEELD[2]); cv.hl(103, 89, 10, STEELD[3]); cv.vl(108, 91, 8, STEELD[2]); cv.ell(108, 99, 4, 1, STEELD[1]); cv.shadow(104, 100, 9, 2)
    # front wall with doorway
    cv.rect(0, 150, 58, 10, '#05070a'); cv.rect(86, 150, 58, 10, '#05070a')
    cv.hl(0, 150, 58, CYAN[1]); cv.hl(86, 150, 58, CYAN[1])
    cv.save(os.path.join(OUT, 'warden-lab.png'))

def front():
    f = Canvas(W, H, 42)
    # glass lab table: top 96..99 with a lit edge, steel frame and legs to 128
    f.ell(72, 128, 42, 3, '#000000', .35)
    f.rect(30, 95, 84, 4, GLASSC, .55); f.hl(30, 95, 84, '#ffffff', .8)
    f.hl(30, 99, 84, CYAN[3]); f.hl(30, 100, 84, CYAN[2], .8)
    f.rect(32, 101, 80, 2, STEELD[2])
    for lx in (34, 106):
        f.rect(lx, 103, 4, 24, STEELD[2]); f.vl(lx, 103, 24, STEELD[3]); f.rect(lx - 3, 126, 10, 2, STEELD[1])
    f.rect(38, 116, 68, 2, STEELD[1], .9)                        # low stretcher
    # on the table: sample rack, analyser with screen, a robot arm
    f.box(38, 89, 16, 5, WHITE)
    for k in range(5): f.vl(40 + k * 3, 85, 4, GLASSC); f.P(40 + k * 3, 87, [CYAN[2], GREEN, CYAN[2], AMBER, CYAN[2]][k])
    f.box(84, 84, 16, 10, WHITE); f.rect(86, 86, 8, 5, '#041018'); f.hl(87, 88, 6, CYAN[2]); f.P(97, 87, GREEN); f.P(97, 89, AMBER)
    # robot arm (white segments, cyan joints), base at (106, 94)
    f.box(102, 90, 9, 4, WHITE)
    for (x, y) in ((106, 89), (107, 82), (101, 77)):
        f.disc(x, y, 2, CYAN[2]); f.P(x, y, CYAN[3])
    for k in range(7): f.rect(106 + k // 6, 88 - k, 2, 1, WHITE[3])
    for k in range(6): f.rect(106 - k, 81 - k // 2, 2, 1, WHITE[3])
    f.vl(99, 77, 3, STEELD[3]); f.P(98, 80, STEELD[3]); f.P(100, 80, STEELD[3])
    push(f, 8)
    f.save(os.path.join(OUT, 'warden-lab-front.png'))

back(); front()
