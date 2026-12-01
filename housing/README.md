# Bridge housing (ESP32-P4-NANO)

A soft squircle in matte white with no screws: the base snaps into the cover,
and the cover clamps the board. A status light glows through the top, and the
address (helixbridge.local, 192.168.4.1) is written on the underside.
`bridge.scad` (OpenSCAD) is the source.

Print `cover_print.stl` (top face down) and `plate_print.stl` (bottom face down),
no supports, in white or natural PLA/PETG so the light shows through
(`GLOW = false` gives a pinhole for dark filament).

    openscad -D 'part="cover_print"' -o cover_print.stl bridge.scad
    openscad -D 'part="plate_print"' -o plate_print.stl bridge.scad

Outside 66.8 x 58.8 x 28.1 mm. Hardware: 4 stick-on rubber feet (8 mm) and one
5 mm WS2812D-F5 in the holder under the top.

Printer settings (tuned for a Creality Ender-3 V2 Neo: 0.4 mm nozzle, Bowden, PLA):

- 0.2 mm layers, 0.4 mm line width, 205-210 °C, bed 60 °C, 20% gyroid infill, no supports or brim.
- Cover: 6 walls (the 2.4 mm wall is six lines, so no gap fill), 5 top/bottom layers.
- Plate: 3 walls (the clips are three lines thick).
- Elephant-foot compensation 0.2 mm ("Initial Layer Horizontal Expansion" -0.2 in Cura or Creality Print).
- Seam at the back.
- Outer walls 25-30 mm/s, against ringing on the flat sides.
- Bridges 20-25 mm/s with the fan at 100%, for the 25 mm span over the USB/Ethernet opening.
- Minimum layer time 10 s, so the thin clip tops can cool.
- Retraction 5 mm at 45 mm/s.

Assembly: set the board on the base's four pins, then press the cover down
over it until the four clips click. The posts under the top hold the board.
To open it, put a coin in the notch on either plain side and lever the base
out.

Fit check against Waveshare's board model (ESP32-P4-Nano.zip from their wiki):

    uv venv -p 3.12 .venv && uv pip install -p .venv/bin/python build123d trimesh manifold3d
    openscad -D 'part="cover"' -o cover.stl bridge.scad && openscad -D 'part="plate"' -o plate.stl bridge.scad
    .venv/bin/python fitcheck.py ESP32-P4-NANO.stp cover.stl plate.stl
