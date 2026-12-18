#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define BRIDGE_PORT 7349
#define OUT_MAX 2048    // largest single transfer (a host frame is at most 64 bytes at full speed)
#define BURST_MAX 4096  // largest burst of host frames in one client message

void wifi_start(void);
const char *wifi_state(void);   // "joining", "home" or "own"
const char *wifi_ip(void);

// Who holds the Helix: one client at a time, either hxcli/hxrelay-style TCP or the web editor.
enum { OWNER_NONE = 0, OWNER_TCP = 1, OWNER_WS = 2 };
bool bridge_begin(int owner);               // claim the Helix for a client; false if busy or absent
void bridge_end(int owner);                 // release it (no-op if that owner does not hold it)
int  bridge_owner(void);

// Status LED (led.c): the Saola's RGB LED on GPIO18.
enum { NET_JOINING = 0, NET_HOME = 1, NET_OWN_AP = 2 };
void led_start(void);
void led_net(int state);
void led_helix(bool present);
void led_client(bool connected);
void led_activity(void);      // a USB transfer went by
void led_error(void);         // something failed; flashes red for a few seconds

// Loudness meter (meter.c), fed by the USB audio stream (usb_link.c)
void meter_set_rate(unsigned rate);
void meter_feed(const uint8_t *data, size_t bytes, unsigned channels);

// Web side (web.c)
void web_start(void);
void web_log_start(void);  // capture the log for /log
void web_send(const uint8_t *data, size_t len); // one IN transfer to the WebSocket client
void web_kick(void);
void web_meter_send(const char *json, size_t len); // one reading to every /meter listener
bool web_mount_www(void);
void web_unmount_www(void);
bool web_up(void);

// ota.c (web.c passes its server to ota_register)
#include "esp_http_server.h"
void ota_register(httpd_handle_t server);
void reamp_register(httpd_handle_t server);  // POST /reamp (reamp.c)   // POST /ota, POST /ota-www
void ota_confirm_start(void);                // a firmware on trial confirms itself once the network is up
const char *ota_slot(void);                  // the app slot running, "ota_0" or "ota_1"
bool ota_on_trial(void);                     // running a new firmware that hasn't confirmed itself yet

// USB side (usb_link.c)
typedef void (*usb_rx_fn)(const uint8_t *data, size_t len); // one IN transfer
void usb_link_start(void);
bool usb_link_ready(void);                  // Helix enumerated
bool usb_link_power_cycle(void);
size_t usb_link_config_desc(uint8_t *out, size_t cap);
void usb_link_audio_stats(char *out, size_t cap);
size_t usb_link_audio_dump(uint8_t *out, size_t cap);   // one raw capture transfer   // JSON counters for /status.json   // raw configuration descriptor, 0 if no Helix            // port power off/on; false if a client holds the Helix
// Play `play` (mono, 48 kHz, may be NULL) into USB playback channels out_ch/out_ch+1 (0-based: 0 = USB 1/2,
// 2 = USB 3/4) while recording capture channel rec_ch (0-based: 0 = USB 1, 6 = the DI) into rec. Blocks.
// Returns samples recorded; err: 0 ok, 1 no audio stream, 2 busy, 3 stalled.
void usb_link_audio_quiesce(void);          // stop both audio streams cleanly before a restart
size_t usb_link_reamp(const float *play, size_t play_n, int out_ch, float *rec, size_t rec_n, int rec_ch, int *err);
bool usb_session_open(usb_rx_fn on_rx);     // claim + clear halts + start reading
int  usb_session_write(const uint8_t *data, size_t len, uint32_t timeout_ms); // 0 ok, -1 failed
int  usb_session_write_burst(const uint8_t *buf, size_t len); // several frames, paced by the Helix's acks
void usb_session_close(void);               // stop reading + release
uint8_t *usb_out_buffer(void);              // OUT_MAX bytes, filled before usb_session_write
extern volatile bool usb_session_failed;    // set from USB context when the device went away
void bridge_kick(void);                     // main.c: drop the TCP client (called from USB context)
