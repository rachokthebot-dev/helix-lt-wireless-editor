// Helix Bridge housing for the Waveshare ESP32-P4-NANO.
//
// Design language: a soft squircle in one piece of matte white, no visible
// screws, one status light that glows through the top skin and is invisible
// when off, and the writing on the underside.
//
// Two parts:
//   cover - the shell; print it top face down for a smooth top
//   plate - the base the board screws onto; print it bottom face down
//
// Coordinates follow Waveshare's STEP model of the board (ESP32-P4-NANO.stp):
// the PCB spans x 0..50, y 0..50. z = 0 is the bottom of the cover.
//
//   openscad -D 'part="cover"' -o cover.stl bridge.scad
//   openscad -D 'part="plate"' -o plate.stl bridge.scad

part = "assembled";   // assembled | exploded | cover | plate | cover_print | plate_print

/* [Fit] */
WALL     = 2.2;    // side walls
TOP      = 2.0;    // top thickness
PLATE    = 2.4;    // base plate thickness
RECESS   = 0.8;    // the plate sits this far up inside the cover: a shadow line, like a Mac mini's base
FIT      = 0.25;   // clearance between plate and cover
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

/* [Screws] */
SCREW_PILOT = 2.2;  // M2.5 self-tapping; 3.6 for heat-set inserts
BOSS_D      = 5.6;
FOOT_D      = 8.4;  // rubber feet cover the four plate screws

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
BOSSES = [[X0 + 3, 6], [X1 - 3, 6], [X0 + 3, 45], [X1 - 3, 45]];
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

module cover() {
  difference() {
    union() {
      difference() {
        body();
        translate([0, 0, -1]) linear_extrude(Z_CEIL + 1) cavity2d();
      }
      // screw bosses hang from the ceiling to the plate
      for (b = BOSSES) translate([b[0], b[1], Z_PLATE_TOP]) cylinder(d = BOSS_D, h = Z_CEIL - Z_PLATE_TOP + 0.01);
      // light holder
      translate([LED[0], LED[1], Z_CEIL - LED_DEPTH]) cylinder(d = LED_D + 2.4, h = LED_DEPTH + 0.01);
    }
    for (b = BOSSES) translate([b[0], b[1], Z_PLATE_TOP - 0.01]) cylinder(d = SCREW_PILOT, h = 9);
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
      translate([0, 0, RECESS]) linear_extrude(PLATE) offset(delta = -FIT) cavity2d();
      for (h = HOLES) translate([h[0], h[1], Z_PLATE_TOP - 0.01]) cylinder(r = 2.6, h = UNDER + 0.01);
    }
    for (h = HOLES) translate([h[0], h[1], Z_PLATE_TOP + 0.8]) cylinder(d = SCREW_PILOT, h = UNDER);
    // screws up into the cover, countersunk, hidden under the feet
    for (b = BOSSES) translate([b[0], b[1], 0]) {
      cylinder(d = 2.9, h = 10);
      translate([0, 0, RECESS + 1.0]) cylinder(d1 = 5.2, d2 = 2.9, h = 1.15);
      cylinder(d = 5.2, h = RECESS + 1.01);
      cylinder(d = FOOT_D, h = RECESS + 0.8);
    }
    // ventilation: a ring of holes under the board
    for (i = [0:35]) let(t = 360 * i / 36) translate([CX + 17 * cos(t), CY + 17 * sin(t), 0]) cylinder(d = 1.8, h = 10, $fn = 16);
    // writing on the underside, read from below
    translate([CX, CY, RECESS - 0.01]) mirror([1, 0, 0]) linear_extrude(0.5) {
      translate([0, 2.2]) text("Helix Bridge", size = 3.8, font = "Helvetica Neue:style=Medium", halign = "center", valign = "center");
      translate([0, -3.4]) text("Designed in California", size = 2.0, font = "Helvetica Neue", halign = "center", valign = "center");
      translate([0, -7.0]) text("ESP32-P4  ·  5V USB-C", size = 1.8, font = "Helvetica Neue", halign = "center", valign = "center");
    }
  }
}

if (part == "cover") cover();
else if (part == "plate") plate();
else if (part == "cover_print") translate([0, 0, H]) rotate([180, 0, 0]) cover();
else if (part == "plate_print") translate([0, 0, -RECESS]) plate();
else if (part == "exploded") { cover(); translate([0, 0, -24]) plate(); }
else { color("#f4f4f2") cover(); color("#dcdcda") plate(); }

echo(str("outside ", 2 * (AX + WALL), " x ", 2 * (AY + WALL), " x ", H, " mm"));
