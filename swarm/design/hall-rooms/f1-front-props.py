# Room 6 props that stand in front of the wall car: mushroom lamp (left) and vase with branches (right).
# Same drawing calls as smith-rooms.py f1(), on a transparent canvas the size of the room.
import os
from pixlib import *
cv=Canvas(128,144,6)
cv.ell(12,38,5,2.5,'#e8e2d4'); cv.hl(8,37,9,'#f8f4ea'); cv.vl(12,40,4,'#8a8f9c'); cv.hl(9,43,7,'#6a6e78')
cv.box(104,36,4,8,CREAM)
for (bx2,by2,h2) in ((105,26,10),(103,28,8),(107,27,9)): cv.vl(bx2,by2,h2,'#6a5a46'); cv.P(bx2,by2,'#e8efe4'); cv.P(bx2+1,by2+2,'#e8efe4')
cv.save(os.path.join(os.path.dirname(os.path.abspath(__file__)),'smith-6-front.png'))
grow(cv,134).save(os.path.join(os.path.dirname(os.path.abspath(__file__)),'smith-6-front-160.png')); print('ok')
