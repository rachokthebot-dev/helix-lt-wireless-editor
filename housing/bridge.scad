// Helix Bridge housing for the Waveshare ESP32-P4-NANO.
//
// Design language: a soft squircle in one piece of matte white, no screws at
// all (the base snaps in and clamps the board), one status light that glows through the top skin and is invisible
// when off, and the address on the underside.
//
// Two parts:
//   cover - the shell; print it top face down for a smooth top
//   plate - the base: the board sits on its pins, four clips snap it into the
//           cover, whose posts clamp the board; print it bottom face down
//
// Coordinates follow Waveshare's STEP model of the board (ESP32-P4-NANO.stp):
// the PCB spans x 0..50, y 0..50. z = 0 is the bottom of the cover.
//
//   openscad -D 'part="cover"' -o cover.stl bridge.scad
//   openscad -D 'part="plate"' -o plate.stl bridge.scad

part = "assembled";   // [assembled, exploded, cover, plate, cover_print, plate_print]

/* [Show (assembled and exploded views)] */
SHOW_COVER  = true;
SHOW_PLATE  = true;
COVER_GHOST = false;  // see-through cover, to look inside

/* [Fit] */
WALL     = 2.4;    // side walls: six 0.4 mm lines, no gap fill
TOP      = 2.0;    // top thickness
PLATE    = 2.4;    // base plate thickness
RECESS   = 0.8;    // the plate sits this far up inside the cover: a shadow line, like a Mac mini's base
FIT      = 0.35;   // clearance between plate and cover, per side (FDM on an Ender-class printer)
PORT_M   = 0.5;    // margin around each port opening
CHAMFER  = 0.6;    // outer chamfer on port openings
FILLET   = 1.8;    // top edge rounding
SQUIRCLE = 6;      // superellipse exponent: 2 = ellipse, higher = squarer

/* [Board] */
PCB    = 1.6;
UNDER  = 5.0;      // PCB bottom above the plate; the USB-A pins reach 3.76 mm below the PCB
TALL   = 14.45;    // USB-A receptacle top above the PCB
HEAD   = 1.8;      // room above the tallest part
HOLES  = [[2.45, 2.45], [47.55, 2.45], [2.45, 47.55], [47.55, 47.55]];  // M2.5

/* [Status light] */
GLOW      = true;  // true: lights through a 0.6 mm skin (print in white or natural); false: a 1.4 mm pinhole
SKIN      = 0.6;
LED_D     = 5.2;   // 5 mm WS2812D-F5
LED_DEPTH = 9;     // holder tube length below the top

/* [Snap fit] */
CLIP_W   = 8;      // clip width along the wall
CLIP_T   = 1.2;    // arm thickness at the hook (three 0.4 mm lines); ~1.2% strain as it flexes
CLIP_ROOT = 1.6;   // arm thickness at the plate: the arm bends across its layer lines, so the root is thicker and filleted
CLIP_L   = 10;     // arm height above the plate
HOOK     = 1.0;    // hook depth; it passes the wall with HOOK - FIT of flex
LEAD     = 1.6;    // height of the lead-in ramp on top of the hook
CLIP_Y   = [15.8, 33.8];  // clip centres on both plain (x) sides
PIN_D    = 2.3;    // locating pins through the board's 2.7 mm holes, stopping short of its top
POST_D   = 3.6;    // clamp posts from the ceiling onto the board around its holes
FOOT_D   = 8.4;    // stick-on rubber feet sit in shallow pockets
FEET     = [[-23, -19], [23, -19], [-23, 19], [23, 19]];  // from the centre

$fn = 64;

// ---------------- derived ----------------
CX = 25; CY = 24.8;               // cavity centre
AX = 31.0; AY = 27.0;             // cavity half sizes: x -6..56, y -2.2..51.8
Z_PLATE_TOP = RECESS + PLATE;
Z_PCB_BOT   = Z_PLATE_TOP + UNDER;
Z_PCB_TOP   = Z_PCB_BOT + PCB;
Z_CEIL      = Z_PCB_TOP + TALL + HEAD;
H           = Z_CEIL + TOP;
Y0 = CY - AY; Y1 = CY + AY; X0 = CX - AX; X1 = CX + AX;
Z_HOOK_TOP = Z_PLATE_TOP + CLIP_L;
LED = [CX, CY];

function se(a, b, n, k = 120) = [for (i = [0:k - 1]) let(t = 360 * i / k, c = cos(t), s = sin(t))
  [a * sign(c) * pow(abs(c), 2 / n), b * sign(s) * pow(abs(s), 2 / n)]];

module cavity2d(grow = 0) { translate([CX, CY]) offset(r = grow) polygon(se(AX, AY, SQUIRCLE)); }
module outer2d(inset = 0) { offset(delta = -inset) cavity2d(WALL); }

// Outer body: straight sides, a quarter-round into the top. The squircle is convex,
// so a hull of thin slices follows the fillet exactly.
module body() {
  hull() {
    linear_extrude(0.01) outer2d();
    for (i = [0:8]) let(t = 90 * i / 8)
      translate([0, 0, H - FILLET + FILLET * sin(t) - 0.01])
        linear_extrude(0.01) outer2d(FILLET * (1 - cos(t)));
  }
}

// A rounded-rectangle port opening through a wall on the y axis, chamfered on the outside.
module port(x0, x1, z0, z1, r, y_wall, outward) {
  w = x1 - x0; h = z1 - z0;
  module rr(g) translate([(x0 + x1) / 2, (z0 + z1) / 2]) offset(r = r + g) square([max(w - 2 * r, 0.01), max(h - 2 * r, 0.01)], center = true);
  ys = outward > 0 ? y_wall : y_wall - WALL - 2;
  // straight through
  translate([0, ys - 1, 0]) rotate([-90, 0, 0]) mirror([0, 1, 0]) linear_extrude(WALL + 4) rr(0);
  // chamfer at the outside face
  yo = outward > 0 ? y_wall + WALL : y_wall - WALL;
  hull() {
    translate([0, yo - outward * CHAMFER, 0]) rotate([-90, 0, 0]) mirror([0, 1, 0]) linear_extrude(0.01) rr(0);
    translate([0, yo + outward * 0.01, 0]) rotate([-90, 0, 0]) mirror([0, 1, 0]) linear_extrude(0.01) rr(CHAMFER);
  }
}

// The clip hook's profile in the wall's frame: u outward from the arm's outer face, z up.
module hook2d() {
  polygon([[0, Z_HOOK_TOP], [HOOK, Z_HOOK_TOP - LEAD], [0, Z_HOOK_TOP - LEAD - HOOK]]);
}
// Places a 2D profile in (u, z) on a plain wall: side -1 is x = X0, side 1 is x = X1.
module on_wall(y, side, w) {
  x = side < 0 ? X0 + FIT : X1 - FIT;
  translate([x, y + w / 2, 0]) rotate([90, 0, 0]) mirror([side < 0 ? 1 : 0, 0, 0]) linear_extrude(w) children();
}
module clip(y, side) {
  on_wall(y, side, CLIP_W) {
    // tapered arm, plus a 45-degree fillet on its inner side at the root
    polygon([[-CLIP_ROOT - 1.2, Z_PLATE_TOP - 0.01], [0, Z_PLATE_TOP - 0.01], [0, Z_HOOK_TOP], [-CLIP_T, Z_HOOK_TOP],
             [-CLIP_ROOT, Z_PLATE_TOP + 1.2]]);
    hook2d();
  }
}
// The groove's floor runs at 45 degrees, 0.15 under the hook's catch face: the plate barely moves once in, and
// printed upside down the floor is a self-supporting slope instead of a flat overhang.
module groove(y, side) {
  d = HOOK + 0.2;
  zc = Z_HOOK_TOP - LEAD - HOOK - 0.15;  // the catch face starts at (0, zc + 0.15) and rises at 45 degrees
  // from the arm face (u = 0), not the wall: the wall is not quite flat
  on_wall(y, side, CLIP_W + 0.8) polygon([[0, zc], [d, zc + d], [d, Z_HOOK_TOP + 0.5], [0, Z_HOOK_TOP + 0.5]]);
}

module cover() {
  difference() {
    union() {
      difference() {
        body();
        translate([0, 0, -1]) linear_extrude(Z_CEIL + 1) cavity2d();
        // lead-in chamfer on the rim so the plate finds its way in
        hull() { translate([0, 0, -0.01]) linear_extrude(0.01) cavity2d(0.6); translate([0, 0, 0.6]) linear_extrude(0.01) cavity2d(); }
      }
      // posts hang from the ceiling and clamp the board onto the plate's pins
      for (h = HOLES) translate([h[0], h[1], Z_PCB_TOP]) cylinder(d = POST_D, h = Z_CEIL - Z_PCB_TOP + 0.01);
      // light holder
      translate([LED[0], LED[1], Z_CEIL - LED_DEPTH]) cylinder(d = LED_D + 2.4, h = LED_DEPTH + 0.01);
    }
    // blind grooves inside the plain walls take the plate's clip hooks; the outside stays smooth
    for (y = CLIP_Y, side = [-1, 1]) groove(y, side);
    translate([LED[0], LED[1], Z_CEIL - LED_DEPTH - 0.01]) cylinder(d = LED_D, h = LED_DEPTH + (GLOW ? TOP - SKIN : 0) + 0.01);
    if (!GLOW) translate([LED[0], LED[1], Z_CEIL - 1]) cylinder(d = 1.4, h = TOP + 2);
    // front: Ethernet and USB-A (the Helix) share one opening; they are 0.8 mm apart
    port(6.24 - PORT_M, 30.30 + PORT_M, Z_PCB_TOP + 0.2, Z_PCB_TOP + TALL + PORT_M, 1.2, Y0, -1);
    // back: USB-C, a pill sized for a cable's overmold
    port(24.99 - 6.25, 24.99 + 6.25, Z_PCB_TOP + 1.17 - 3.5, Z_PCB_TOP + 1.17 + 3.5, 3.49, Y1, 1);
    // back: microSD, under the board
    port(6.6, 18.4, Z_PCB_BOT - 2.4, Z_PCB_BOT + 0.2, 0.8, Y1, 1);
  }
}

module plate() {
  difference() {
    union() {
      // the slab, with a 0.5 mm chamfer on the bed-side edge to absorb the first layer's squish (elephant's foot)
      hull() {
        translate([0, 0, RECESS]) linear_extrude(0.01) offset(delta = -FIT - 0.5) cavity2d();
        translate([0, 0, RECESS + 0.5]) linear_extrude(PLATE - 0.5) offset(delta = -FIT) cavity2d();
      }
      for (h = HOLES) translate([h[0], h[1], Z_PLATE_TOP - 0.01]) {
        cylinder(r = 2.6, h = UNDER + 0.01);
        // locating pin, chamfered tip, ends 0.2 under the board's top
        cylinder(d = PIN_D, h = UNDER + PCB - 0.6);
        translate([0, 0, UNDER + PCB - 0.61]) cylinder(d1 = PIN_D, d2 = PIN_D - 0.8, h = 0.4);
      }
      for (y = CLIP_Y, side = [-1, 1]) clip(y, side);
    }
    // stick-on feet
    for (f = FEET) translate([CX + f[0], CY + f[1], RECESS - 0.01]) cylinder(d = FOOT_D, h = 0.5);
    // pry notches between the clips: a coin here levers the plate out
    for (side = [-1, 1]) translate([side < 0 ? X0 - 1 : X1 - 1.2, CY - 3, RECESS - 0.01]) cube([2.2, 6, 1.4]);
    // ventilation: a ring of holes under the board
    for (i = [0:39]) let(t = 360 * i / 40) translate([CX + 20.5 * cos(t), CY + 20.5 * sin(t), 0]) cylinder(d = 1.8, h = 10, $fn = 16);
    // the address on the underside, read from below: bold and large enough that its strokes are at least one
    // nozzle wide, and three layers deep, since it is printed in the first layers where they get squashed
    translate([CX, CY, RECESS - 0.01]) mirror([1, 0, 0]) linear_extrude(0.6) {
      translate([0, 2.6]) resize([33, 0], auto = [true, true]) text("helixbridge.local", size = 4, font = "Helvetica Neue:style=Bold", halign = "center", valign = "center");
      translate([0, -3.6]) resize([22, 0], auto = [true, true]) text("192.168.4.1", size = 4, font = "Helvetica Neue:style=Bold", halign = "center", valign = "center");
    }
  }
}

if (part == "cover") cover();
else if (part == "plate") plate();
else if (part == "cover_print") translate([0, 0, H]) rotate([180, 0, 0]) cover();
else if (part == "plate_print") translate([0, 0, -RECESS]) plate();
else {
  dz = part == "exploded" ? -24 : 0;
  if (SHOW_PLATE) color("#dcdcda") translate([0, 0, dz]) plate();
  if (SHOW_COVER) { if (COVER_GHOST) %cover(); else color("#f4f4f2") cover(); }
}

echo(str("outside ", 2 * (AX + WALL), " x ", 2 * (AY + WALL), " x ", H, " mm"));
