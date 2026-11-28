# Helix LT remote editor

Edit a Line 6 Helix LT from a phone or tablet browser, over Wi-Fi. An ESP32
plugs into the Helix's USB port, speaks the Helix editor protocol, and serves
the editor itself, so there is no app to install.

- `bridge/esp32s2/`: ESP-IDF firmware (USB host, Wi-Fi, web server, status LED).
  Copy `main/secrets.example.h` to `main/secrets.h` and fill in your network.
- `web/`: the browser editor (`src/`) and its hardware and UI tests (`test/`).
  `web/build.sh` packs it for the bridge; `tools/gen-catalog.py` builds the model
  catalog from your own HX Edit install (Line 6's data is not included).
- `housing/`: a printable case for the Waveshare ESP32-P4-NANO.
- `HelixKit/`, `HXEditUI/`, `App/`: the earlier native iPad app.

What it edits: every parameter (Input and Output blocks included), bypass and
values per snapshot, snapshot and preset names, copy/paste/move/delete of
presets and snapshots, HX Edit compatible `.hlx`/`.hls` import and export, undo.
It does not change models or design presets from scratch.

Not affiliated with or endorsed by Line 6 or Yamaha Guitar Group. Helix and
HX Edit are their trademarks. The protocol work builds on TonePush (MIT);
see `THIRD_PARTY_NOTICES`.
