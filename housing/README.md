# Bridge housing (ESP32-P4-NANO)

A soft squircle in matte white: no visible screws, a status light that glows
through the top, writing on the underside. `bridge.scad` (OpenSCAD) is the source.

Print `cover_print.stl` (top face down) and `plate_print.stl` (bottom face down),
no supports, in white or natural PLA/PETG so the light shows through
(`GLOW = false` gives a pinhole for dark filament).

    openscad -D 'part="cover_print"' -o cover_print.stl bridge.scad
    openscad -D 'part="plate_print"' -o plate_print.stl bridge.scad

Outside 66.4 x 58.4 x 28.1 mm. Hardware: 8 x M2.5 x 6 mm self-tapping screws
(4 board, 4 base), 4 rubber feet (8 mm) over the base screws, one 5 mm
WS2812D-F5 in the holder under the top.

Fit check against Waveshare's board model (ESP32-P4-Nano.zip from their wiki):

    uv venv -p 3.12 .venv && uv pip install -p .venv/bin/python build123d trimesh manifold3d
    openscad -D 'part="cover"' -o cover.stl bridge.scad && openscad -D 'part="plate"' -o plate.stl bridge.scad
    .venv/bin/python fitcheck.py ESP32-P4-NANO.stp cover.stl plate.stl
