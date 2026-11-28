# hxbridge (ESP32-S2)

USB-to-Wi-Fi bridge for the Helix LT. The S2 hosts the Helix on its native USB pins
(GPIO19 D-, GPIO20 D+) and serves it on TCP 7349 with the same framing as `hxrelay`:
`[u32 LE length][bytes]`, one USB bulk transfer per message, both directions.
Wiring: `../wiring.html`.

- Joins the home network from `main/secrets.h` (copy `secrets.example.h`); if it gets
  no address within 15 s it starts its own network instead (`192.168.4.1`).
- Advertises `helixbridge.local` and `_hxbridge._tcp` over mDNS.
- One client at a time. The Helix is claimed only while a client is connected; on
  connect: claim, release, claim, CLEAR_FEATURE(HALT) on 0x01 and 0x81.

Build and flash (ESP-IDF 5.5):

    . ~/claude/tools/esp/esp-idf/export.sh
    idf.py build
    idf.py -p /dev/cu.usbserial-21130 flash monitor
