"""The sleeping agent of the quota cottage (QuotaCottage, approved Dec 21): each character's front frame (c<n>-d-0)
with its eyes closed, turned on its side (head to the left, as HallSim's rotate(-90deg)), written at 3x like the other
sliced frames: mod/assets/sprites/c<n>-sleep.png, 96 x 48 (32 x 16 art px).
Usage: python3 swarm/design/hall-rooms/sleep-sprites.py"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pixlib import Canvas, load_png

SPRITES = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'mod', 'assets', 'sprites')
K = 3

for n in range(6):
    big = load_png(os.path.join(SPRITES, f'c{n}-d-0.png'))
    px = [[big.buf[y * K + 1][x * K + 1] for x in range(16)] for y in range(32)]
    skin = px[14][7]
    lid = tuple(max(0, int(v * .45)) for v in skin[:3]) + (255,)
    # Eyes: the black pupils and white glints on rows 13 and 14. Closed: skin, with a dark lid line on row 14.
    eye_cols = set()
    for y in (13, 14):
        for x in range(3, 13):
            if px[y][x][3] and px[y][x][:3] in ((0, 0, 0), (255, 255, 255)):
                px[y][x] = skin; eye_cols.add(x)
    for x in eye_cols: px[14][x] = lid
    out = Canvas(32 * K, 16 * K)
    for y in range(32):
        for x in range(16):
            nx, ny = y, 15 - x                       # a quarter turn counter-clockwise: the head ends up on the left
            for dy in range(K):
                for dx in range(K): out.buf[ny * K + dy][nx * K + dx] = px[y][x]
    out.save(os.path.join(SPRITES, f'c{n}-sleep.png'))
print('ok')
