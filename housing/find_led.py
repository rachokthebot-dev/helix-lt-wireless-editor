from build123d import import_step
import sys
b = import_step(sys.argv[1])
for s in b.solids():
    x = s.bounding_box()
    if 29 < x.min.X < 35 and 45 < x.min.Y < 50 and x.max.Z < 1.5 and x.min.Z >= -0.1:
        print([round(v, 2) for v in (x.min.X, x.max.X, x.min.Y, x.max.Y, x.min.Z, x.max.Z)], round(s.volume, 3))
