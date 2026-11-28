from build123d import import_step
import sys
b = import_step(sys.argv[1])
bb = b.bounding_box()
print("board model bbox", [round(v, 2) for v in (bb.min.X, bb.min.Y, bb.min.Z, bb.max.X, bb.max.Y, bb.max.Z)])
solids = b.solids()
print(len(solids), "solids")
rows = []
for s in solids:
    x = s.bounding_box()
    rows.append((round(x.max.Z, 2), round(x.min.Z, 2), round(x.min.X, 2), round(x.max.X, 2), round(x.min.Y, 2), round(x.max.Y, 2), round(s.volume, 1)))
rows.sort(reverse=True)
for r in rows[:25]: print(r)
print("lowest:"); [print(r) for r in sorted(rows, key=lambda r: r[1])[:8]]
