# Recording the Helix's USB audio from an embedded host

The Line 6 Helix (tested: Helix LT, `0e41:424a`) is a USB Audio Class 2 device: 8 channels each way at
48 kHz, 24-bit samples in 32-bit slots, high speed. On a small USB host (here an ESP32-P4 with ESP-IDF's
`usb_host` stack) its capture endpoint can complete every isochronous request with a **zero-length
packet**, forever. This page is what it takes to get real samples, and how we found out.

## The short answer

1. **Set both streaming interfaces to alt 0 first.** If an earlier stream was cut off (host reset,
   reflash, unplug, port power cycle) without the Helix being taken back to alt 0, the next start gets
   only empty packets. A USB bus reset alone does not clear this.
2. **Set the capture interface (3) _and_ the playback interface (2) to alt 1.** Capture alone returns
   empty packets. The playback interface only has to be selected: no OUT packets are needed, before or
   after capture starts.
3. Poll the IN endpoint (`0x83`) every microframe. In the Linux trace the first real data arrived ~60 ms
   after the second `SET_INTERFACE`; empty packets before that are normal.

The order of the two `SET_INTERFACE` requests does not matter. No `SET_CUR` of the sample rate is
needed: the clock source (ID `0x10`) is fixed at 48 kHz.

| Start sequence (each after a reflash and a port power cycle) | Capture |
|---|---|
| Capture alt 1 only | empty |
| Capture alt 1, IN polling, playback alt 1 200 ms later (as Linux) | **data** |
| Same, OUT packets of silence sent as soon as playback is selected | **data** |
| Both interfaces to alt 1 before IN polling starts | **data** |
| Playback alt 1, but no OUT packets ever | **data** |
| The Linux sequence without the alt 0 reset, after an abrupt stop (2 tries) | empty |

Note: `usb_host_interface_claim()` in ESP-IDF does not send `SET_INTERFACE`; the host has to send it
itself (`bmRequestType 0x01`, `bRequest 0x0B`, `wValue` = alt, `wIndex` = interface).

## The stream

| | |
|---|---|
| Capture | interface 3 alt 1, iso IN `0x83`, async, `wMaxPacketSize` 224, `bInterval` 1 |
| Playback | interface 2 alt 1, iso OUT `0x03`, async, implicit feedback from `0x83` |
| Packet | 192 bytes per microframe = 6 frames × 8 channels × 4 bytes |
| Channels (Helix LT) | 1/2 = USB 1/2 output, 7 = guitar DI |

## How we found it

macOS records from the Helix with no trouble, but there is no way to trace its USB traffic with SIP on.
Instead we ran Ubuntu 24.04 arm64 in a UTM virtual machine on the Mac, passed the Helix through to it
(it enumerated at high speed through QEMU's xHCI), and captured `usbmon` while running `arecord` and
`aplay` together. Linux's `snd-usb-audio` got real samples. Its control traffic was:

```
  524.1 ms  GET_CUR  clock 0x10 sampling frequency  -> 48000
  525.5 ms  SET_INTERFACE  iface 3 alt 1           (IN polling starts: empty packets)
  730.3 ms  SET_INTERFACE  iface 2 alt 1
  791.8 ms  first IN packets with data, 192 B each; first OUT submitted after this
 5836.1 ms  SET_INTERFACE  iface 2 alt 0
 5840.1 ms  SET_INTERFACE  iface 3 alt 0
```

Copying that sequence onto the ESP32-P4 worked the first time, but only because Linux had just left the
Helix at alt 0. The next reflash broke it again, and testing one change at a time (table above)
separated what matters from what doesn't.

The firmware is in [`bridge/esp32p4/main/usb_link.c`](../bridge/esp32p4/main/usb_link.c)
(`audio_start_task`).
