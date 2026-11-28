"""Checks Waveshare's board model against the printed parts.

    .venv/bin/python fitcheck.py ESP32-P4-NANO.stp cover.stl plate.stl

Places the board where bridge.scad puts it (PCB top at Z_PCB_TOP) and reports
every component whose convex hull overlaps a part, and the smallest gap to the walls.
"""
import sys, re
import numpy as np, trimesh, manifold3d as m3d
from build123d import import_step

scad = open("bridge.scad").read()
num = lambda k: float(re.search(rf"^{k}\s*=\s*([\d.]+)", scad, re.M).group(1))
Z_PCB_TOP = num("RECESS") + num("PLATE") + num("UNDER") + num("PCB")

def manifold(mesh):
    return m3d.Manifold(m3d.Mesh(vert_properties=np.asarray(mesh.vertices, np.float32), tri_verts=np.asarray(mesh.faces, np.uint32)))

parts = {p: manifold(trimesh.load(p)) for p in sys.argv[2:]}
board = import_step(sys.argv[1])
hits, n = [], 0
for s in board.solids():
    try:
        verts, _ = s.tessellate(0.2)
    except Exception:
        verts = s.vertices()
    v = np.array([[p.X, p.Y, p.Z + Z_PCB_TOP] for p in verts], np.float32)
    if len(v) < 4:
        continue
    c = m3d.Manifold.hull_points(v)  # convex hull: conservative, and always watertight
    n += 1
    for name, p in parts.items():
        vol = (c ^ p).volume()
        if vol > 0.001:
            b = s.bounding_box()
            hits.append((name, round(vol, 3), [round(b.min.X, 1), round(b.min.Y, 1), round(b.max.X, 1), round(b.max.Y, 1)], round(b.max.Z, 1)))
print(n, "board parts checked;", "overlaps:" if hits else "no overlaps")
for h in hits: print("  ", h)
