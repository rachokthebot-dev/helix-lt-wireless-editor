# Bridge housing (ESP32-P4-NANO)

Two printed parts: `base.stl` (open side up) and `lid.stl` (already flipped, top face down).
`housing.py` generates them with build123d; every opening is placed from Waveshare's
STEP model of the board, and the script checks the board model against the housing.

    uv venv -p 3.12 .venv && uv pip install -p .venv/bin/python build123d
    .venv/bin/python housing.py path/to/ESP32-P4-NANO.stp   # board model: Waveshare's ESP32-P4-Nano.zip

Outside 66.4 x 57.4 x 26.8 mm. Print PETG or PLA, 0.2 mm, 3 walls, 20% infill, no supports.
Hardware: 8 x M2.5 x 6 mm self-tapping screws (4 board, 4 lid), a 5 mm WS2812D-F5 in the
STATUS hole, 4 rubber feet. Tune `GAP`, `PORT_M` and `POST_HOLE` at the top of the script.
