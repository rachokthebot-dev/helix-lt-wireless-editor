# Helix LT Wireless Editor — edit Line 6 Helix presets from an iPad or phone browser

**A wireless HX Edit alternative for the Line 6 Helix LT.** A small ESP32 board
plugs into the Helix's USB port, speaks the Helix editor protocol, and serves a
full preset editor over Wi-Fi. Open `http://helixbridge.local` on an iPad,
iPhone, Android tablet or laptop and tweak your tone from the stage or the couch.
No app to install, no cable to the computer.

![Helix LT browser editor: signal chain across DSP 1 and DSP 2, snapshots along the top, preset list on the left](docs/screenshots/browser-editor.webp)

## Features

- **Edit every parameter** of every block, Input and Output blocks included.
- **Snapshots:** bypass state and parameter values per snapshot, snapshot names.
- **Preset management:** rename, copy, paste, move and delete presets and snapshots.
- **HX Edit compatible files:** import and export `.hlx` presets and `.hls` setlists.
- **Level** (ESP32-P4 bridge only): the loudness of USB 1/2 after the Output block against
  a target, as a moving average over 3, 5 or 10 s that starts afresh on each snapshot or preset
  change. Click a moment on the chart to set the Output level so that moment hits the target,
  in every snapshot or just one. **Record preset** logs the highest average of each snapshot
  while you play through them on the pedal (leaving out the second before each switch); the
  recording's chart then opens with a point per snapshot that you can move, and one click sets
  the Output level of each snapshot to its clean, rhythm or solo target.
- **Undo / redo**, light and dark themes, works on touch screens.
- **Offline by design:** the editor is served from the ESP32 itself and loads
  nothing from the internet.

It edits presets that already exist. It does not swap amp/effect models or
build presets from scratch; use HX Edit for that.

## How it works

```
 iPad / phone browser  ──Wi-Fi──▶  ESP32-S2 bridge  ──USB host──▶  Helix LT
   (web/src editor)              helixbridge.local:7349
                                 serves the editor + relays
                                 the Helix USB protocol
```

- The **ESP32-S2** hosts the Helix on its native USB pins and relays the editor
  protocol over TCP. It joins your home network, or starts its own
  (`192.168.4.1`) if it can't, and advertises `helixbridge.local` over mDNS.
- The **browser editor** (`web/src/`) is plain HTML, CSS and JavaScript, packed
  into the firmware's flash by `web/build.sh`.

## Hardware

| Part | Notes |
|---|---|
| ESP32-S2 dev board | USB host on GPIO19/20. Wiring diagram: [`bridge/wiring.html`](bridge/wiring.html) |
| USB cable to the Helix LT | The bridge claims the Helix only while a browser is connected |
| 3D-printed housing (optional) | OpenSCAD source and STLs in [`housing/`](housing/) |

![3D-printed bridge housing, exploded view: white squircle cover over the board and base plate](docs/screenshots/housing-exploded.webp)

The housing is a matte-white squircle with hidden screws and a status light
that glows through the top. Print the two STLs with no supports in white or
natural PLA/PETG. Dimensions, hardware list and fit-check instructions are in
[`housing/README.md`](housing/README.md).

The ESP32-P4 version ([`bridge/esp32p4/`](bridge/esp32p4/)) also records the Helix's USB
audio, to meter its loudness. Getting real samples out of the Helix from a small USB host
takes two non-obvious steps; they are written up in
[`docs/helix-usb-audio.md`](docs/helix-usb-audio.md).

## Getting started

### 1. Build and flash the bridge firmware (ESP-IDF 5.5)

```bash
cd bridge/esp32s2
cp main/secrets.example.h main/secrets.h   # add your Wi-Fi network
. ~/claude/tools/esp/esp-idf/export.sh
idf.py build
idf.py -p /dev/cu.usbserial-XXXX flash monitor
```

Details in [`bridge/esp32s2/README.md`](bridge/esp32s2/README.md).

### 2. Build the model catalog and pack the editor

```bash
tools/import-hx-assets.sh          # copies data from your own HX Edit install
python3 web/tools/gen-catalog.py   # builds web/src/catalog.json from it
web/build.sh                       # packs web/src for the bridge
```

Line 6's model data is not included in this repo; the catalog is generated
from the copy of HX Edit on your machine.

### 3. Connect

Plug the bridge into the Helix LT, then open `http://helixbridge.local` in any
browser on the same network.

## Tests

`web/test/` holds Playwright UI tests and hardware tests that run against a real
Helix through the bridge:

```bash
cd web && npm install
npm run test:ui       # editor UI
npm run test:device   # needs a connected Helix LT
node test/level.mjs   # Level strip and aligning a recording; needs the ESP32-P4 bridge
```

## Repository layout

| Path | What it is |
|---|---|
| `bridge/esp32s2/` | ESP-IDF firmware: USB host, Wi-Fi, web server, status LED |
| `bridge/esp32p4/` | The same bridge on an ESP32-P4: high-speed USB, Wi-Fi through its ESP32-C6, USB audio loudness meter |
| `web/` | Browser editor (`src/`), tests (`test/`), build tools |
| `housing/` | Printable case (OpenSCAD + STL) |
| `HelixKit/`, `HXEditUI/`, `App/` | The earlier native iPad app (Swift), no longer developed |

## License and trademarks

MIT, see [`LICENSE`](LICENSE). The protocol work builds on TonePush (MIT); see
[`THIRD_PARTY_NOTICES`](THIRD_PARTY_NOTICES).

Not affiliated with or endorsed by Line 6 or Yamaha Guitar Group. Helix and
HX Edit are their trademarks.
