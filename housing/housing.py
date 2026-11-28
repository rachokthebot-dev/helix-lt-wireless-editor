"""3D-printable housing for the Helix bridge on a Waveshare ESP32-P4-NANO.

Two parts, base and lid, printed open side up with no supports. Board
coordinates follow Waveshare's STEP model (ESP32-P4-NANO.stp): the PCB spans
x 0..50, y 0..50 with its top face at z = 0. Every opening below is taken
from that model's component positions, then given a margin.

    uv run --python .venv/bin/python housing.py [path/to/ESP32-P4-NANO.stp]

writes base.stl, lid.stl and their .step files, and, if the board model is
given, checks that no part of the board touches the housing.
"""
import sys
from build123d import *

# ---------------- printing and fit ----------------
WALL = 2.2        # side walls
FLOOR = 2.0       # base floor
LID_T = 2.0       # lid plate
GAP = 0.6         # clearance between board edges/ports and the walls
PORT_M = 0.5      # extra margin around each port opening
R_OUT = 3.0       # outside corner radius

# ---------------- board (from the STEP model) ----------------
PCB_T = 1.6
UNDER = 5.0               # PCB bottom above the floor: the USB-A pins reach 3.76 mm below the PCB
TALLEST = 14.45           # USB-A receptacle top above the PCB
HOLES = [(2.45, 2.45), (47.55, 2.45), (2.45, 47.55), (47.55, 47.55)]  # 2.7 mm holes, M2.5
FRONT_Y = -1.65           # USB-A face sticks out 1.65 mm past the bottom edge
BACK_Y = 51.20            # USB-C face sticks out 1.2 mm past the top edge

# Interior, in board coordinates. The sides are widened to fit the lid screw posts beside the headers.
SIDE_ROOM = 6.0
X0, X1 = -SIDE_ROOM, 50 + SIDE_ROOM
Y0, Y1 = FRONT_Y - 0.05, BACK_Y + 0.05
Z_PCB_BOT = FLOOR + UNDER            # in housing coordinates (floor underside at z = 0)
Z_PCB_TOP = Z_PCB_BOT + PCB_T
INNER_H = UNDER + PCB_T + TALLEST + 1.8
H_BASE = FLOOR + INNER_H            # base wall height; the lid sits on top

OX, OY = X0 - WALL, Y0 - WALL       # outer box origin in board coordinates
OW, OD = (X1 - X0) + 2 * WALL, (Y1 - Y0) + 2 * WALL

def bx(x): return x  # board x -> housing x (same origin)

# ---------------- openings (board x/y, height above the PCB top) ----------------
# Front wall (y = Y0): RJ45 (x 6.24..22.28, 13.6 tall) and USB-A (x 23.1..30.3, 14.45 tall), one shared opening.
FRONT_OPEN = dict(x0=6.24 - PORT_M, x1=30.30 + PORT_M, z0=0.2, z1=TALLEST + PORT_M)
# Back wall (y = Y1): USB-C (x 20.2..29.78, z -0.91..3.25), sized for a cable's overmold.
USBC = dict(cx=24.99, cz=1.17, w=12.5, h=7.0)
# Back wall, under the board: TF card slot (x 6.78..18.13, under the PCB).
TF = dict(x0=6.6, x1=18.4, h=2.6)
# Lid: power LED window (x 31.05..33.25, y 48.37..49.67), BOOT and RESET pin holes, status LED.
POWER_LED = (32.15, 49.02, 3.0)
BUTTONS = [(36.89, 48.45, "BOOT"), (42.69, 48.45, "RST")]
STATUS_LED = (32.0, 33.0, 5.3)      # a 5 mm addressable LED (WS2812D-F5) wired to a GPIO header pin

# Lid screw posts: beside the GPIO headers (x 0.21..5.29 and 44.71..49.79), clear of them.
POSTS = [(X0 + 3.0, 6.0), (X1 - 3.0, 6.0), (X0 + 3.0, 45.0), (X1 - 3.0, 45.0)]
POST_D, POST_HOLE = 5.6, 2.2         # M2.5 self-tapping screws, or 3.6 for M2.5 heat-set inserts
LIP = 1.6                            # lid lip depth, keys the lid into the walls


def rounded_box(x, y, w, d, h, r):
    with BuildPart() as p:
        with BuildSketch(Plane.XY.offset(0)):
            with Locations((x + w / 2, y + d / 2)):
                RectangleRounded(w, d, r)
        extrude(amount=h)
    return p.part


def base():
    outer = rounded_box(OX, OY, OW, OD, H_BASE, R_OUT)
    inner = Pos(0, 0, FLOOR) * rounded_box(X0, Y0, X1 - X0, Y1 - Y0, H_BASE, max(R_OUT - WALL, 0.6))
    part = outer - inner

    # standoffs under the board's four holes, with a pilot for M2.5 screws from above
    for hx, hy in HOLES:
        s = Pos(bx(hx), hy, FLOOR) * Cylinder(2.6, UNDER, align=(Align.CENTER, Align.CENTER, Align.MIN))  # 2.6: clears parts under the board near the holes
        part += s
        part -= Pos(bx(hx), hy, FLOOR + 0.8) * Cylinder(1.1, UNDER, align=(Align.CENTER, Align.CENTER, Align.MIN))

    # lid screw posts, full height, with pilots
    for px, py in POSTS:
        part += Pos(px, py, FLOOR) * Cylinder(POST_D / 2, INNER_H, align=(Align.CENTER, Align.CENTER, Align.MIN))
        part -= Pos(px, py, H_BASE - 9) * Cylinder(POST_HOLE / 2, 10, align=(Align.CENTER, Align.CENTER, Align.MIN))

    # front opening: RJ45 + USB-A
    f = FRONT_OPEN
    part -= Pos((f["x0"] + f["x1"]) / 2, Y0 - WALL / 2, Z_PCB_TOP + (f["z0"] + f["z1"]) / 2) * Box(f["x1"] - f["x0"], WALL * 3, f["z1"] - f["z0"])
    # back: USB-C (rounded slot) and TF card slot
    with BuildPart() as c:
        with BuildSketch(Plane.XZ.offset(-(Y1 + WALL + 1))):
            with Locations((USBC["cx"], Z_PCB_TOP + USBC["cz"])):
                RectangleRounded(USBC["w"], USBC["h"], 2.5)
        extrude(amount=WALL + 2)
    part -= c.part
    part -= Pos((TF["x0"] + TF["x1"]) / 2, Y1 + WALL / 2, Z_PCB_BOT - TF["h"] / 2 + 0.2) * Box(TF["x1"] - TF["x0"], WALL * 3, TF["h"])

    # side vents, high on the walls, away from the Wi-Fi module end
    for side_x in (OX, OX + OW):
        for i in range(5):
            y = 14 + i * 6.0
            part -= Pos(side_x, y, H_BASE - 6.5) * Box(WALL * 3, 2.4, 7.0)

    # engraved labels on the outside walls
    def engrave(text, size, plane, depth=0.6):
        with BuildPart() as t:
            with BuildSketch(plane):
                Text(text, font_size=size, font_style=FontStyle.BOLD)
            extrude(amount=-depth)
        return t.part
    for label, cx in (("LAN", (6.24 + 22.28) / 2), ("HELIX", (23.1 + 30.3) / 2 + 1.2)):
        part -= engrave(label, 3.4, Plane(origin=(cx, OY, 3.6), x_dir=(1, 0, 0), z_dir=(0, -1, 0)))
    back = Plane(origin=(USBC["cx"], OY + OD, Z_PCB_TOP + USBC["cz"] + 6.8), x_dir=(-1, 0, 0), z_dir=(0, 1, 0))
    part -= engrave("5V / USB-C", 3.4, back)
    # rubber-foot recesses
    for fx, fy in ((OX + 7, OY + 7), (OX + OW - 7, OY + 7), (OX + 7, OY + OD - 7), (OX + OW - 7, OY + OD - 7)):
        part -= Pos(fx, fy, 0) * Cylinder(4.2, 0.8, align=(Align.CENTER, Align.CENTER, Align.MIN))
    return part


def lid():
    plate = Pos(0, 0, H_BASE) * rounded_box(OX, OY, OW, OD, LID_T, R_OUT)
    # lip that drops inside the walls
    lip_o = Pos(0, 0, H_BASE - LIP) * rounded_box(X0 + 0.25, Y0 + 0.25, X1 - X0 - 0.5, Y1 - Y0 - 0.5, LIP, max(R_OUT - WALL, 0.6))
    lip_i = Pos(0, 0, H_BASE - LIP - 0.1) * rounded_box(X0 + 1.85, Y0 + 1.85, X1 - X0 - 3.7, Y1 - Y0 - 3.7, LIP + 0.2, 0.6)
    part = plate + (lip_o - lip_i)
    # notches in the lip where the posts are
    for px, py in POSTS:
        part -= Pos(px, py, H_BASE - LIP - 0.1) * Cylinder(POST_D / 2 + 0.4, LIP + 0.1, align=(Align.CENTER, Align.CENTER, Align.MIN))
        # countersunk screw holes
        part -= Pos(px, py, H_BASE - 1) * Cylinder(1.4, LID_T + 2, align=(Align.CENTER, Align.CENTER, Align.MIN))
        part -= Pos(px, py, H_BASE + LID_T - 1.4) * Cone(1.4, 2.7, 1.41, align=(Align.CENTER, Align.CENTER, Align.MIN))
    top = H_BASE + LID_T
    lx, ly, ld = POWER_LED
    part -= Pos(lx, ly, H_BASE - 1) * Cylinder(ld / 2, LID_T + 2, align=(Align.CENTER, Align.CENTER, Align.MIN))
    for bxp, byp, _ in BUTTONS:
        part -= Pos(bxp, byp, H_BASE - 1) * Cylinder(1.3, LID_T + 2, align=(Align.CENTER, Align.CENTER, Align.MIN))
    sx, sy, sd = STATUS_LED
    part -= Pos(sx, sy, H_BASE - 1) * Cylinder(sd / 2, LID_T + 2, align=(Align.CENTER, Align.CENTER, Align.MIN))

    def emboss(text, size, x, y, rot=0, depth=0.5):
        with BuildPart() as t:
            with BuildSketch(Plane.XY.offset(top)):
                with Locations((x, y)):
                    Text(text, font_size=size, font_style=FontStyle.BOLD, rotation=rot)
            extrude(amount=-depth)
        return t.part
    part -= emboss("HELIX BRIDGE", 5.2, 25, 18)
    part -= emboss("STATUS", 2.8, sx, sy - 5.2)
    part -= emboss("PWR", 2.4, lx - 4.6, ly)
    for bxp, byp, name in BUTTONS:
        part -= emboss(name[0], 2.4, bxp, byp - 3.0)   # B and R
    return part


if __name__ == "__main__":
    b, l = base(), lid()
    export_stl(b, "base.stl"); export_step(b, "base.step")
    # the lid prints upside down (top face on the bed)
    export_stl(Rot(180, 0, 0) * l, "lid.stl"); export_step(l, "lid.step"); export_stl(l, "lid-assembled.stl")
    print(f"outside {OW:.1f} x {OD:.1f} x {H_BASE + LID_T:.1f} mm; base {b.volume / 1000:.1f} cm3, lid {l.volume / 1000:.1f} cm3")
    if len(sys.argv) > 1:
        board = Pos(0, 0, Z_PCB_TOP) * import_step(sys.argv[1])
        hits = []
        for s in board.solids():
            for name, part in (("base", b), ("lid", l)):
                inter = s & part
                v = inter.volume if inter else 0
                if v > 0.01:
                    bb = s.bounding_box()
                    hits.append((name, round(v, 2), [round(bb.min.X, 1), round(bb.min.Y, 1), round(bb.max.X, 1), round(bb.max.Y, 1), round(bb.max.Z - Z_PCB_TOP, 1)]))
        print("board touches the housing:", hits or "nowhere")
        # a light stand-in for previews: the PCB plus a box per component
        boxes = [Pos(0, 0, Z_PCB_BOT) * Box(50, 50, PCB_T, align=(Align.MIN, Align.MIN, Align.MIN))]
        for s in board.solids():
            if s.volume > 1.0:
                bb = s.bounding_box()
                boxes.append(Pos(bb.min.X, bb.min.Y, bb.min.Z) * Box(bb.size.X, bb.size.Y, bb.size.Z, align=(Align.MIN, Align.MIN, Align.MIN)))
        export_stl(Compound(boxes), "board-preview.stl")
