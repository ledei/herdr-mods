"""The Hall's streets (HallSim): cobble on an 8 px grid, tiled under the room cards. The Hall no longer draws them. Writes street.png next to itself
(256 x 256 art px). Usage: python3 swarm/design/hall-rooms/street.py"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from pixlib import Canvas

S = 256
cv = Canvas(S, S, 8)
cv.rect(0, 0, S, S, '#37312c')
for y in range(0, S, 8):
    for x in range(0, S, 8):
        cv.rect(x + 1, y + 1, 6, 6, cv.rnd.choice(['#3a3430', '#3d3631', '#352f2b', '#3a3430']))
        cv.hl(x + 1, y + 1, 5, '#463d36', .5)
        cv.hl(x, y + 7, 8, '#2a2522', .7); cv.vl(x + 7, y, 8, '#2a2522', .7)
cv.save(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'street.png')); print('ok')
