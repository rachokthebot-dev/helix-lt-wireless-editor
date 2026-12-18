# hxbridge (ESP32-P4-NANO)

The Helix bridge on a Waveshare ESP32-P4-NANO. Same services as the S2 version (`../esp32s2`):
the web editor at `http://helixbridge.local/` over a WebSocket, and TCP 7349 with the
`[u32 LE length][bytes]` framing used by `hxcli`/`hxrelay`. What differs:

- **High-speed USB.** The Helix plugs into the board's Type-A port and enumerates at high
  speed, with its full configuration (editor, USB audio, MIDI, HID). Its configuration
  descriptor needs `CONFIG_USB_HOST_CONTROL_TRANSFER_MAX_SIZE=4096`. IN transfers are one
  512-byte packet each; frames are reassembled as on the S2.
- **Wi-Fi through the on-board ESP32-C6** over SDIO (`esp_hosted` + `esp_wifi_remote`, same
  `esp_wifi` API). The C6 must run esp_hosted 3.1.0, matching the host component. The board
  shipped with older C6 firmware that dropped the link; it was reflashed over the C6's UART on
  header P2 (wiring: `../c6-flash-wiring.html`). Later C6 updates can go over SDIO.
- `/usb-reset` (POST) switches the Type-A port's power off and on. It re-enumerates the Helix,
  but a wedged editor session on the Helix still needs a power cycle of the Helix itself.
- On the first OUT timeout the last 48 frame headers each way are written to `/log`.
- No status LED on this board; `LED_GPIO` in `main/led.c` is -1 until one is wired.

Build and flash (ESP-IDF **5.5.6**: 5.5.1 does not support P4 chip revision 3):

    . ~/claude/tools/esp/esp-idf-v5.5.6/export.sh
    ../../web/build.sh            # the editor into web/dist, packed into the www partition
    idf.py build
    idf.py -p /dev/cu.usbmodem5C930107511 flash

`main/secrets.h` (gitignored, copy `secrets.example.h`) holds the home network, the
bridge's own access point and `OTA_PASSWORD`.

## Updates over Wi-Fi

The flash holds two firmware slots (`ota_0`, `ota_1`), so a running bridge can take a new
firmware without the cable. The new firmware starts **on trial**: once its network and web
server have been up for 10 s it confirms itself; if that hasn't happened within 90 s, or it
crashes or hangs first, the bootloader goes back to the firmware before. The editor's files
(`www` partition) have no second copy, but they can always be sent again: the update
endpoint lives in the firmware.

Flash over USB once to switch an older bridge to this partition table (`idf.py flash` above;
it erases nothing else, the network settings in NVS stay). After that:

    ../../web/build.sh && idf.py build
    ./ota.sh                     # editor files, then firmware; or ./ota.sh <host> www|app

or use **Update** on the bridge's status page (`http://helixbridge.local/status.html`).
Both send the file with `OTA_PASSWORD` and its SHA-256; the bridge receives it whole and
checks it before writing anything. `/status.json` shows the running `slot` and whether it
is still on `trial`. Opening the serial port resets the board; read the log at
`http://<bridge>/log` instead.
