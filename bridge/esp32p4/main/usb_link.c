// USB host side: finds the Helix, and per TCP session claims interface 0,
// clears both endpoint halts, keeps one IN transfer in flight and does
// blocking OUT writes. Mirrors HelixUSB/LibUSBPipe.swift.
#include <string.h>
#include <math.h>
#include <stdio.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/semphr.h"
#include "esp_log.h"
#include "esp_intr_alloc.h"
#include "usb/usb_host.h"
#include "esp_heap_caps.h"
#include "esp_timer.h"
#include "bridge.h"

static const char *TAG = "usb";

#define HELIX_VID 0x0E41
#define EP_OUT 0x01
#define EP_IN  0x81
// One max-size packet per IN transfer (512 bytes at high speed, the P4's Type-A
// port). A bulk transfer only ends on a short packet, so a bigger buffer would
// sit on any device frame that is an exact multiple of the packet size until
// the next frame arrives, and the device waits for our ack before sending one:
// a stall. Frames are reassembled here instead.
#define IN_SIZE 512
#define REASM_MAX 4096

static usb_host_client_handle_t s_client;
static usb_device_handle_t s_dev;           // NULL until a Helix is open
static volatile uint8_t s_new_addr;         // set by the client callback
static volatile bool s_dev_gone;

static usb_transfer_t *s_in, *s_out, *s_ctrl;
static SemaphoreHandle_t s_out_done, s_ctrl_done, s_in_stopped;
static volatile bool s_reading;             // session wants IN resubmitted
static usb_rx_fn s_on_rx;
volatile bool usb_session_failed;

static void host_lib_task(void *arg)
{
    while (1) {
        uint32_t flags;
        usb_host_lib_handle_events(portMAX_DELAY, &flags);
        if (flags & USB_HOST_LIB_EVENT_FLAGS_NO_CLIENTS) usb_host_device_free_all();
    }
}

static void client_cb(const usb_host_client_event_msg_t *msg, void *arg)
{
    if (msg->event == USB_HOST_CLIENT_EVENT_NEW_DEV) ESP_LOGI(TAG, "device at address %d", msg->new_dev.address);
    if (msg->event == USB_HOST_CLIENT_EVENT_NEW_DEV) s_new_addr = msg->new_dev.address;
    else if (msg->event == USB_HOST_CLIENT_EVENT_DEV_GONE) s_dev_gone = true;
}

// ---- session janitor ----
// A client that vanishes (tab closed, iPad asleep, Wi-Fi gone) never sends the
// closing HELLO, and the Helix's session layer does not forgive that: it can
// stop answering until power-cycled. So the bridge follows each channel's
// sequence and ack numbers and, if a client leaves a channel open, closes it
// the way HX Edit quits: an ack, then a bare HELLO.
typedef struct { uint16_t dev, host, next_seq; uint32_t ack; volatile uint32_t peer_ack; bool open; } chan_t;
static chan_t s_ch[4];

static chan_t *chan(uint16_t dev, bool create)
{
    for (int i = 0; i < 4; i++) if (s_ch[i].dev == dev) return &s_ch[i];
    if (!create) return NULL;
    for (int i = 0; i < 4; i++) if (!s_ch[i].dev) { s_ch[i] = (chan_t){ .dev = dev }; return &s_ch[i]; }
    return NULL;
}

// Frame trace: the last TRACE_N frame headers each way, dumped to the log when an OUT write times out,
// so a wedge leaves a record of what led up to it.
#define TRACE_N 48
typedef struct { uint32_t ms; uint16_t len, dst, src, seq, type; uint8_t flags, out; } trace_t;
static trace_t s_trace[TRACE_N];
static unsigned s_trace_head;
static void trace_dump(void)
{
    static bool done;  // only the first wedge: later sessions on a wedged Helix would overwrite it in /log
    if (done) return;
    done = true;
    ESP_LOGW(TAG, "last %d frames (ms dir len flags dst src seq type):", TRACE_N);
    for (unsigned i = 0; i < TRACE_N; i++) {
        trace_t *t = &s_trace[(s_trace_head + i) % TRACE_N];
        if (!t->ms) continue;
        ESP_LOGW(TAG, "%lu %s %u %02x %04x %04x %u %04x", (unsigned long)t->ms, t->out ? ">" : "<", t->len, t->flags, t->dst, t->src, t->seq, t->type);
    }
}

static void note_frames(const uint8_t *b, size_t n, bool from_host)
{
    size_t pos = 0;
    while (n - pos >= 16) {
        size_t len = b[pos] | b[pos + 1] << 8 | b[pos + 2] << 16;
        if (pos + 8 + len > n || len < 8) break;
        uint8_t flags = b[pos + 3];
        uint16_t dst = b[pos + 4] | b[pos + 5] << 8, src = b[pos + 6] | b[pos + 7] << 8;
        const uint8_t *p = b + pos + 8;
        uint16_t seq = p[0] << 8 | p[1], type = p[2] << 8 | p[3];
        s_trace[s_trace_head++ % TRACE_N] = (trace_t){ (uint32_t)(esp_timer_get_time() / 1000), (uint16_t)len, dst, src, seq, type, flags, from_host };
        if (from_host) {
            chan_t *c = chan(dst, true);
            if (c) {
                c->host = src;
                c->next_seq = seq + 1;
                c->ack = p[4] | p[5] << 8 | p[6] << 16 | (uint32_t)p[7] << 24;
                if (type == 0x02) c->open = flags == 0x28; // HELLO: opening (handshake flag) or closing
            }
        } else {
            chan_t *c = chan(src, false);
            if (c) {
                c->peer_ack = p[4] | p[5] << 8 | p[6] << 16 | (uint32_t)p[7] << 24; // how much of our data it has taken
                if (type & 0x04) c->ack += len - 8;  // data the client has not acknowledged yet
            }
        }
        pos += (8 + len + 3) & ~(size_t)3;
    }
}

static int close_left_open(void)
{
    int closed = 0;
    for (int i = 0; i < 4; i++) {
        chan_t *c = &s_ch[i];
        if (!c->dev || !c->open) continue;
        for (int k = 0; k < 2; k++) {
            uint16_t type = k == 0 ? 0x08 : 0x02, seq = c->next_seq++;
            uint8_t f[16] = { 8, 0, 0, 0x18, c->dev & 0xff, c->dev >> 8, c->host & 0xff, c->host >> 8,
                              seq >> 8, seq & 0xff, type >> 8, type & 0xff,
                              c->ack & 0xff, (c->ack >> 8) & 0xff, (c->ack >> 16) & 0xff, c->ack >> 24 };
            if (usb_session_write(f, sizeof(f), 1000) != 0) return closed;
        }
        c->open = false;
        closed++;
    }
    return closed;
}

// Device frames: [u24 LE payload length][flags][dst u16][src u16][payload],
// padded to 4 bytes except, sometimes, the last one in a transfer.
static uint8_t s_reasm[REASM_MAX];
static size_t s_reasm_len;

// True when the bytes so far are whole frames, i.e. a transfer could end here.
static bool whole_frames(const uint8_t *b, size_t n)
{
    size_t pos = 0;
    while (pos < n) {
        if (n - pos < 8) return false;
        size_t len = b[pos] | b[pos + 1] << 8 | b[pos + 2] << 16;
        size_t end = pos + 8 + len, padded = pos + ((8 + len + 3) & ~(size_t)3);
        if (end > n) return false;
        if (padded >= n) return true;
        pos = padded;
    }
    return true;
}

// Collects device frames from 64-byte packets and passes them on as soon as
// what has arrived is whole frames. Neither packet nor transfer boundaries can
// be trusted for this: a transfer that is an exact multiple of 64 bytes has no
// short packet to end it, and a frame can straddle two transfers.
static void reassemble(const uint8_t *data, size_t n)
{
    if (s_reasm_len + n > REASM_MAX) {
        ESP_LOGE(TAG, "IN reassembly overflow; dropping %u bytes", (unsigned)s_reasm_len);
        s_reasm_len = 0;
        usb_session_failed = true;
        bridge_kick();
        return;
    }
    memcpy(s_reasm + s_reasm_len, data, n);
    s_reasm_len += n;
    // Pass on only whole frames: a frame can straddle two device transfers.
    if (s_reasm_len && whole_frames(s_reasm, s_reasm_len)) {
        note_frames(s_reasm, s_reasm_len, false);
        if (s_on_rx) s_on_rx(s_reasm, s_reasm_len);
        s_reasm_len = 0;
    }
}

static void in_cb(usb_transfer_t *t)
{
    if (t->status == USB_TRANSFER_STATUS_COMPLETED) {
        if (t->actual_num_bytes || s_reasm_len) reassemble(t->data_buffer, t->actual_num_bytes);
        if (s_reading && usb_host_transfer_submit(t) == ESP_OK) return;
        if (s_reading) ESP_LOGW(TAG, "IN resubmit failed");
    } else if (t->status != USB_TRANSFER_STATUS_CANCELED) {
        ESP_LOGW(TAG, "IN transfer ended with status %d", t->status);
        led_error();
        usb_session_failed = true;
        bridge_kick();
    }
    xSemaphoreGive(s_in_stopped);
}

static void out_cb(usb_transfer_t *t) { xSemaphoreGive(s_out_done); }
static void ctrl_cb(usb_transfer_t *t) { xSemaphoreGive(s_ctrl_done); }

// ---- USB audio: the Helix's output (interface 3 alt 1, isochronous IN 0x83) into the loudness meter ----
// 8 channels of 24-bit audio in 4-byte slots, up to 7 frames per 125 us microframe. Runs while the Helix
// is attached, independent of editor sessions on interface 0.
#define AUDIO_IFACE 3
#define AUDIO_ALT 1
#define AUDIO_EP 0x83
#define AUDIO_MPS 224
#define AUDIO_CHANNELS 8
#define AUDIO_CLOCK_ID 0x10   // the clock source entity in the Helix's audio control interface
#define AUDIO_PKTS 8          // 1 ms per transfer, as Line 6's own driver requests
#define AUDIO_XFERS 8
static usb_transfer_t *s_ax[AUDIO_XFERS], *s_actrl, *s_ox[AUDIO_XFERS];
static volatile bool s_audio_on;
static volatile int s_audio_inflight;
// Silent audio to the Helix (interface 2 alt 1, isochronous OUT 0x03): its capture endpoint is an implicit-feedback
// endpoint, paired with this one, and may only run while the host also plays. 6 frames of 8 x 32-bit zeros per microframe.
#define OUT_IFACE 2
#define OUT_EP 0x03
#define OUT_PKT 192
#define PLAY_SILENCE 1   // the Helix streams only full duplex: macOS switches interfaces 2 and 3 to alt 1 even to record
static volatile int s_out_inflight;
static volatile uint32_t s_ox_done, s_ox_ok; static volatile int s_ox_last = -1;
static volatile uint32_t s_op_ok, s_op_bad; static volatile int s_op_status = -1, s_op_actual = -1;
// Diagnostic: a quiet 440 Hz tone on USB 1/2 (about -30 dBFS) instead of silence, to hear whether playback reaches the Helix.
#define TEST_TONE 0
static uint32_t s_tone_phase;
static void fill_tone(usb_transfer_t *t)
{
    if (!TEST_TONE) return;
    int32_t *f = (int32_t *)t->data_buffer;
    for (int n = 0; n < AUDIO_PKTS * 6; n++) {
        float x = 0.125f * sinf(2.0f * 3.14159265f * 440.0f * (float)(s_tone_phase++ % 48000) / 48000.0f);
        int32_t v = (int32_t)(x * 2147483647.0f) & 0xFFFFFF00;
        f[n * 8 + 0] = v; f[n * 8 + 1] = v;
    }
}
// Reamp job: play a mono buffer into one USB playback pair while recording one capture channel, both starting
// on the next transfer. The Helix is the clock (implicit feedback); 6 frames per microframe is its 48 kHz rate.
static const float *volatile s_job_play; static volatile size_t s_job_play_n, s_job_play_pos; static volatile int s_job_out_ch;
static float *volatile s_job_rec; static volatile size_t s_job_rec_n, s_job_rec_pos; static volatile int s_job_rec_ch;
static volatile bool s_job_on;
static volatile bool s_out_started;   // defined with the playback start below
static void fill_job(usb_transfer_t *t)
{
    int32_t *f = (int32_t *)t->data_buffer;
    memset(f, 0, AUDIO_PKTS * OUT_PKT);
    if (!s_job_on || !s_job_play) return;
    int c = s_job_out_ch;
    for (int n = 0; n < AUDIO_PKTS * 6 && s_job_play_pos < s_job_play_n; n++) {
        float x = s_job_play[s_job_play_pos++];
        if (x > 1.0f) x = 1.0f; else if (x < -1.0f) x = -1.0f;
        int32_t v = (int32_t)(x * 2147483392.0f) & 0xFFFFFF00;
        f[n * 8 + c] = v; f[n * 8 + c + 1] = v;
    }
}
static void record_job(const uint8_t *data, size_t bytes)
{
    if (!s_job_on || !s_job_rec) return;
    size_t stride = 4u * AUDIO_CHANNELS, n = bytes / stride;
    int c = s_job_rec_ch;
    for (size_t k = 0; k < n && s_job_rec_pos < s_job_rec_n; k++) {
        const uint8_t *q = data + k * stride + 4 * c;
        int32_t v = (int32_t)((uint32_t)q[0] | (uint32_t)q[1] << 8 | (uint32_t)q[2] << 16 | (uint32_t)q[3] << 24);
        s_job_rec[s_job_rec_pos++] = (float)v * (1.0f / 2147483648.0f);
    }
}
size_t usb_link_reamp(const float *play, size_t play_n, int out_ch, float *rec, size_t rec_n, int rec_ch, int *err)
{
    *err = 0;
    if (!s_audio_on || !s_out_started) { *err = 1; return 0; }   // no audio stream from the Helix
    if (s_job_on) { *err = 2; return 0; }
    s_job_play = play; s_job_play_n = play ? play_n : 0; s_job_play_pos = 0; s_job_out_ch = out_ch;
    s_job_rec = rec; s_job_rec_n = rec_n; s_job_rec_pos = 0; s_job_rec_ch = rec_ch;
    s_job_on = true;
    int64_t limit = esp_timer_get_time() + (int64_t)(rec_n / 48 + 3000) * 1000;
    while (s_job_rec_pos < s_job_rec_n && esp_timer_get_time() < limit) vTaskDelay(pdMS_TO_TICKS(20));
    s_job_on = false;
    vTaskDelay(pdMS_TO_TICKS(20));   // let the callbacks see it
    size_t got = s_job_rec_pos;
    ESP_LOGI(TAG, "reamp: played %u of %u samples, recorded %u of %u", (unsigned)s_job_play_pos, (unsigned)s_job_play_n, (unsigned)got, (unsigned)rec_n);
    s_job_play = NULL; s_job_rec = NULL;
    if (got < rec_n) *err = 3;       // the stream stalled
    return got;
}
static void audio_out_cb(usb_transfer_t *t)
{
    for (int i = 0; i < t->num_isoc_packets; i++) {
        if (t->isoc_packet_desc[i].status == USB_TRANSFER_STATUS_COMPLETED) s_op_ok++; else { s_op_bad++; s_op_status = t->isoc_packet_desc[i].status; }
        s_op_actual = t->isoc_packet_desc[i].actual_num_bytes;
    }
    if (TEST_TONE) fill_tone(t); else fill_job(t);
    s_ox_done++; s_ox_last = t->status; if (t->status == USB_TRANSFER_STATUS_COMPLETED) s_ox_ok++;
    if (s_audio_on && t->status != USB_TRANSFER_STATUS_NO_DEVICE && t->status != USB_TRANSFER_STATUS_CANCELED
        && usb_host_transfer_submit(t) == ESP_OK) return;
    s_out_inflight--;
}
static SemaphoreHandle_t s_actrl_done;

static volatile uint32_t s_ax_nonzero; static volatile int s_ax_rem = -1, s_ax_nz_at = -1; static volatile uint8_t s_ax_sample[32]; static volatile int64_t s_ax_nz_ms;
static volatile uint32_t s_ax_done, s_ax_pkts, s_ax_bytes, s_ax_bad; static volatile int s_ax_last = -1, s_ax_pkt_status = -1;
void usb_link_audio_stats(char *out, size_t cap)
{
    char hex[65]; for (int i = 0; i < 32; i++) sprintf(hex + 2 * i, "%02x", s_ax_sample[i]);
    int n0 = snprintf(out, cap, "{\"last_nz_ms\":%lld,\"nz_at\":%d,\"sample\":\"%s\",\"rest\":", (long long)s_ax_nz_ms, s_ax_nz_at, hex);
    out += n0; cap -= n0;
    snprintf(out, cap, "{\"out_pkt_ok\":%lu,\"out_pkt_bad\":%lu,\"out_pkt_status\":%d,\"out_pkt_actual\":%d,\"nonzero\":%lu,\"pkt0\":%d,\"out_xfers\":%lu,\"out_ok\":%lu,\"out_last\":%d,\"on\":%s,\"inflight\":%d,\"xfers\":%lu,\"pkts\":%lu,\"bytes\":%lu,\"bad\":%lu,\"last_status\":%d,\"pkt_status\":%d}",
             (unsigned long)s_op_ok, (unsigned long)s_op_bad, s_op_status, s_op_actual, (unsigned long)s_ax_nonzero, s_ax_rem, (unsigned long)s_ox_done, (unsigned long)s_ox_ok, s_ox_last, s_audio_on ? "true" : "false", s_audio_inflight, (unsigned long)s_ax_done, (unsigned long)s_ax_pkts, (unsigned long)s_ax_bytes,
             (unsigned long)s_ax_bad, s_ax_last, s_ax_pkt_status);
    size_t m = strlen(out); if (m + 2 < cap) { out[m] = '}'; out[m + 1] = 0; }
}

// Playback silence, started once the Helix sends its first capture data (as Linux does).
static usb_device_handle_t s_out_dev; static volatile bool s_out_started;
static void start_out(void)
{
    s_out_started = true;
    for (int i = 0; i < AUDIO_XFERS; i++) {
        esp_err_t e = usb_host_transfer_submit(s_ox[i]);
        if (e == ESP_OK) s_out_inflight++; else ESP_LOGE(TAG, "audio: OUT submit failed: %s", esp_err_to_name(e));
    }
}
static uint8_t s_ax_dump[AUDIO_PKTS * AUDIO_MPS]; static volatile int s_ax_dump_want;
size_t usb_link_audio_dump(uint8_t *out, size_t cap)
{
    s_ax_dump_want = 1;
    for (int i = 0; i < 50 && s_ax_dump_want; i++) vTaskDelay(pdMS_TO_TICKS(10));
    size_t n = sizeof(s_ax_dump) < cap ? sizeof(s_ax_dump) : cap;
    memcpy(out, s_ax_dump, n);
    return s_ax_dump_want ? 0 : n;
}
static void audio_cb(usb_transfer_t *t)
{
    if (s_ax_dump_want) { memcpy(s_ax_dump, t->data_buffer, sizeof(s_ax_dump)); s_ax_dump_want = 0; }
    s_ax_done++; s_ax_last = t->status;
    // Diagnostic: does data land in the buffer even when the reported length is 0?
    for (int i = 0; i < AUDIO_PKTS * AUDIO_MPS; i++) if (t->data_buffer[i]) {
        s_ax_nonzero++; s_ax_nz_at = i; memcpy((void *)s_ax_sample, t->data_buffer + (i & ~31), 32); s_ax_nz_ms = esp_timer_get_time() / 1000; break; }
    s_ax_rem = t->isoc_packet_desc[0].actual_num_bytes;
    if (t->status == USB_TRANSFER_STATUS_COMPLETED) {
        for (int i = 0; i < t->num_isoc_packets; i++) {
            usb_isoc_packet_desc_t *d = &t->isoc_packet_desc[i];
            if (d->status != USB_TRANSFER_STATUS_COMPLETED) { s_ax_bad++; s_ax_pkt_status = d->status; }
            if (d->actual_num_bytes) { s_ax_pkts++; s_ax_bytes += d->actual_num_bytes; }
            if (d->status == USB_TRANSFER_STATUS_COMPLETED && d->actual_num_bytes)
                meter_feed(t->data_buffer + i * AUDIO_MPS, d->actual_num_bytes, AUDIO_CHANNELS);
            if (d->status == USB_TRANSFER_STATUS_COMPLETED && d->actual_num_bytes)
                record_job(t->data_buffer + i * AUDIO_MPS, d->actual_num_bytes);
        }
        if (s_out_dev && !s_out_started && s_ax_pkts) start_out();
    }
    memset(t->data_buffer, 0, AUDIO_PKTS * AUDIO_MPS);
    if (s_audio_on && t->status != USB_TRANSFER_STATUS_NO_DEVICE && t->status != USB_TRANSFER_STATUS_CANCELED
        && usb_host_transfer_submit(t) == ESP_OK) return;
    s_audio_inflight--;
}
static void actrl_cb(usb_transfer_t *t) { xSemaphoreGive(s_actrl_done); }

// The stream's sample rate: UAC2 GET CUR of the clock source's sampling frequency control.
static unsigned audio_rate(usb_device_handle_t dev)
{
    usb_setup_packet_t *sp = (usb_setup_packet_t *)s_actrl->data_buffer;
    sp->bmRequestType = 0xA1; sp->bRequest = 0x01; sp->wValue = 0x0100; sp->wIndex = AUDIO_CLOCK_ID << 8 | 1; sp->wLength = 4;
    s_actrl->device_handle = dev; s_actrl->bEndpointAddress = 0; s_actrl->num_bytes = sizeof(usb_setup_packet_t) + 4;
    xSemaphoreTake(s_actrl_done, 0);
    if (usb_host_transfer_submit_control(s_client, s_actrl) != ESP_OK) return 0;
    if (xSemaphoreTake(s_actrl_done, pdMS_TO_TICKS(1000)) != pdTRUE || s_actrl->status != USB_TRANSFER_STATUS_COMPLETED) return 0;
    const uint8_t *r = s_actrl->data_buffer + sizeof(usb_setup_packet_t);
    return r[0] | r[1] << 8 | r[2] << 16 | (unsigned)r[3] << 24;
}

// UAC2 SET CUR of the sampling frequency: some devices only start streaming once the host has set it.
static bool audio_set_rate(usb_device_handle_t dev, unsigned rate)
{
    usb_setup_packet_t *sp = (usb_setup_packet_t *)s_actrl->data_buffer;
    sp->bmRequestType = 0x21; sp->bRequest = 0x01; sp->wValue = 0x0100; sp->wIndex = AUDIO_CLOCK_ID << 8 | 1; sp->wLength = 4;
    uint8_t *d = s_actrl->data_buffer + sizeof(usb_setup_packet_t);
    d[0] = rate; d[1] = rate >> 8; d[2] = rate >> 16; d[3] = rate >> 24;
    s_actrl->device_handle = dev; s_actrl->bEndpointAddress = 0; s_actrl->num_bytes = sizeof(usb_setup_packet_t) + 4;
    xSemaphoreTake(s_actrl_done, 0);
    if (usb_host_transfer_submit_control(s_client, s_actrl) != ESP_OK) return false;
    return xSemaphoreTake(s_actrl_done, pdMS_TO_TICKS(1000)) == pdTRUE && s_actrl->status == USB_TRANSFER_STATUS_COMPLETED;
}

// SET_INTERFACE: usb_host_interface_claim() only selects the alternate setting's descriptors on our side;
// the device keeps streaming nothing until it is told to switch.
static bool set_interface(usb_device_handle_t dev, uint8_t iface, uint8_t alt)
{
    usb_setup_packet_t *sp = (usb_setup_packet_t *)s_actrl->data_buffer;
    sp->bmRequestType = 0x01; sp->bRequest = 0x0B; sp->wValue = alt; sp->wIndex = iface; sp->wLength = 0;
    s_actrl->device_handle = dev; s_actrl->bEndpointAddress = 0; s_actrl->num_bytes = sizeof(usb_setup_packet_t);
    xSemaphoreTake(s_actrl_done, 0);
    if (usb_host_transfer_submit_control(s_client, s_actrl) != ESP_OK) return false;
    bool ok = xSemaphoreTake(s_actrl_done, pdMS_TO_TICKS(1000)) == pdTRUE && s_actrl->status == USB_TRANSFER_STATUS_COMPLETED;
    if (!ok) ESP_LOGW(TAG, "audio: SET_INTERFACE %u alt %u failed", iface, alt);
    return ok;
}

// UAC2 GET CUR of the clock-valid control (CS 0x02): true once the Helix's clock runs at the set rate.
static int audio_clock_valid(usb_device_handle_t dev)
{
    usb_setup_packet_t *sp = (usb_setup_packet_t *)s_actrl->data_buffer;
    sp->bmRequestType = 0xA1; sp->bRequest = 0x01; sp->wValue = 0x0200; sp->wIndex = AUDIO_CLOCK_ID << 8 | 1; sp->wLength = 1;
    s_actrl->device_handle = dev; s_actrl->bEndpointAddress = 0; s_actrl->num_bytes = sizeof(usb_setup_packet_t) + 1;
    xSemaphoreTake(s_actrl_done, 0);
    if (usb_host_transfer_submit_control(s_client, s_actrl) != ESP_OK) return -1;
    if (xSemaphoreTake(s_actrl_done, pdMS_TO_TICKS(1000)) != pdTRUE || s_actrl->status != USB_TRANSFER_STATUS_COMPLETED) return -1;
    return s_actrl->data_buffer[sizeof(usb_setup_packet_t)];
}

// Runs in its own task: the control request and the interface claim wait on the client task's event loop.
static void audio_start_task(void *arg)
{
    usb_device_handle_t dev = arg;
    unsigned rate = audio_rate(dev);
    if (!rate) { ESP_LOGW(TAG, "audio: no sample rate from the Helix; assuming 48 kHz"); rate = 48000; }
    meter_set_rate(rate);
    esp_err_t r = PLAY_SILENCE ? usb_host_interface_claim(s_client, dev, OUT_IFACE, 1) : ESP_FAIL;
    if (PLAY_SILENCE && r != ESP_OK) ESP_LOGE(TAG, "audio: claim of the playback interface failed: %s", esp_err_to_name(r));
    else for (int i = 0; i < AUDIO_XFERS; i++) {
        s_ox[i]->device_handle = dev; s_ox[i]->bEndpointAddress = OUT_EP; s_ox[i]->num_bytes = AUDIO_PKTS * OUT_PKT;
        s_ox[i]->callback = audio_out_cb;
        memset(s_ox[i]->data_buffer, 0, AUDIO_PKTS * OUT_PKT);
        fill_tone(s_ox[i]);
        for (int k = 0; k < AUDIO_PKTS; k++) s_ox[i]->isoc_packet_desc[k].num_bytes = OUT_PKT;
    }
    r = usb_host_interface_claim(s_client, dev, AUDIO_IFACE, AUDIO_ALT);
    if (r != ESP_OK) { ESP_LOGE(TAG, "audio: claim failed: %s", esp_err_to_name(r)); vTaskDelete(NULL); }
    // As Linux snd-usb-audio does (usbmon trace, ~/claude/lab/linux-vm/traces): rate read above, capture
    // interface to alt 1, IN polling running, then ~200 ms later playback to alt 1. The Helix's first real IN
    // packet comes ~60 ms after that, and only then does the host start OUT (implicit feedback: capture paces playback).
    // Both streaming interfaces to alt 0 first. A stream cut off without that (reflash, unplug, port power
    // cycle) leaves the Helix sending only empty packets on the next start.
    set_interface(dev, OUT_IFACE, 0); set_interface(dev, AUDIO_IFACE, 0);
    vTaskDelay(pdMS_TO_TICKS(50));
    set_interface(dev, AUDIO_IFACE, AUDIO_ALT);
    s_audio_on = true;
    for (int i = 0; i < AUDIO_XFERS; i++) {
        s_ax[i]->device_handle = dev; s_ax[i]->bEndpointAddress = AUDIO_EP; s_ax[i]->num_bytes = AUDIO_PKTS * AUDIO_MPS;
        s_ax[i]->callback = audio_cb;
        for (int k = 0; k < AUDIO_PKTS; k++) s_ax[i]->isoc_packet_desc[k].num_bytes = AUDIO_MPS;
        if (usb_host_transfer_submit(s_ax[i]) == ESP_OK) s_audio_inflight++;
        else ESP_LOGE(TAG, "audio: submit failed");
    }
    vTaskDelay(pdMS_TO_TICKS(200));
    // The playback interface must be at alt 1 too, or capture stays empty; OUT packets themselves are not needed.
    if (PLAY_SILENCE) { s_out_dev = dev; set_interface(dev, OUT_IFACE, 1); }
    ESP_LOGI(TAG, "audio: streaming the Helix's output, %u Hz, %d channels (metering 1/2)", rate, AUDIO_CHANNELS);
    vTaskDelete(NULL);
}

// Before a restart: let both audio streams run dry and put both streaming interfaces back to alt 0. A stream
// cut off mid-flight (reboot, OTA) leaves the Helix's playback stuck until it is power-cycled: macOS then got
// silence too (2026-12-18). Runs from any task; the control requests are completed by the client task.
void usb_link_audio_quiesce(void)
{
    usb_device_handle_t dev = s_dev;
    if (!dev || !s_audio_on) return;
    s_job_on = false;
    s_audio_on = false;
    for (int i = 0; i < 50 && (s_audio_inflight > 0 || s_out_inflight > 0); i++) vTaskDelay(pdMS_TO_TICKS(10));
    set_interface(dev, OUT_IFACE, 0);
    set_interface(dev, AUDIO_IFACE, 0);
    ESP_LOGI(TAG, "audio: streams stopped for restart (in flight %d/%d)", s_audio_inflight, s_out_inflight);
}

// Called from the client task when the Helix goes away: stop the stream and release the interface.
static void audio_stop(void)
{
    if (!s_audio_on) return;
    s_audio_on = false;
    s_out_dev = NULL; s_out_started = false;
    usb_host_endpoint_halt(s_dev, AUDIO_EP);
    usb_host_endpoint_flush(s_dev, AUDIO_EP);
    for (int i = 0; i < 100 && s_audio_inflight > 0; i++) usb_host_client_handle_events(s_client, pdMS_TO_TICKS(10));
    usb_host_endpoint_halt(s_dev, OUT_EP);
    usb_host_endpoint_flush(s_dev, OUT_EP);
    for (int i = 0; i < 100 && s_out_inflight > 0; i++) usb_host_client_handle_events(s_client, pdMS_TO_TICKS(10));
    usb_host_endpoint_clear(s_dev, AUDIO_EP);
    usb_host_endpoint_clear(s_dev, OUT_EP);
    usb_host_interface_release(s_client, s_dev, AUDIO_IFACE);
    usb_host_interface_release(s_client, s_dev, OUT_IFACE);
    ESP_LOGI(TAG, "audio: stopped");
}

static void open_device(uint8_t addr)
{
    usb_device_handle_t dev;
    if (usb_host_device_open(s_client, addr, &dev) != ESP_OK) return;
    const usb_device_desc_t *d;
    usb_host_get_device_descriptor(dev, &d);
    usb_device_info_t info;
    usb_host_device_info(dev, &info);
    if (d->idVendor != HELIX_VID) {
        ESP_LOGW(TAG, "ignoring %04x:%04x", d->idVendor, d->idProduct);
        usb_host_device_close(s_client, dev);
        return;
    }
    ESP_LOGI(TAG, "Helix %04x:%04x connected, %s speed", d->idVendor, d->idProduct,
             info.speed == USB_SPEED_HIGH ? "high" : info.speed == USB_SPEED_FULL ? "full" : "low");
    s_dev = dev;
    led_helix(true);
    if (info.speed == USB_SPEED_HIGH) xTaskCreate(audio_start_task, "audio_start", 4096, dev, 5, NULL);
}

static void client_task(void *arg)
{
    usb_host_client_config_t cfg = {
        .is_synchronous = false,
        .max_num_event_msg = 5,
        .async = { .client_event_callback = client_cb, .callback_arg = NULL },
    };
    ESP_ERROR_CHECK(usb_host_client_register(&cfg, &s_client));
    while (1) {
        usb_host_client_handle_events(s_client, portMAX_DELAY);
        if (s_new_addr) { uint8_t a = s_new_addr; s_new_addr = 0; open_device(a); }
        if (s_dev_gone && s_dev) {
            ESP_LOGW(TAG, "Helix disconnected");
            usb_session_failed = true;
            s_reading = false;
            bridge_kick();
            // The session owner releases the interface; wait until it has, then close.
            while (s_on_rx) {
                usb_host_client_handle_events(s_client, pdMS_TO_TICKS(10));
            }
            audio_stop();
            usb_host_device_close(s_client, s_dev);
            s_dev = NULL;
            led_helix(false);
            s_dev_gone = false;
        }
    }
}

void usb_link_start(void)
{
    usb_host_config_t host = { .skip_phy_setup = false, .intr_flags = ESP_INTR_FLAG_LEVEL1 };
    ESP_ERROR_CHECK(usb_host_install(&host));
    ESP_LOGI(TAG, "USB host up on the high-speed port; waiting for the Helix");
    s_out_done = xSemaphoreCreateBinary();
    s_ctrl_done = xSemaphoreCreateBinary();
    s_in_stopped = xSemaphoreCreateBinary();
    ESP_ERROR_CHECK(usb_host_transfer_alloc(IN_SIZE, 0, &s_in));
    ESP_ERROR_CHECK(usb_host_transfer_alloc(OUT_MAX, 0, &s_out));
    ESP_ERROR_CHECK(usb_host_transfer_alloc(64, 0, &s_ctrl));
    ESP_ERROR_CHECK(usb_host_transfer_alloc(64, 0, &s_actrl));
    s_actrl->callback = actrl_cb;
    s_actrl_done = xSemaphoreCreateBinary();
    for (int i = 0; i < AUDIO_XFERS; i++) ESP_ERROR_CHECK(usb_host_transfer_alloc(AUDIO_PKTS * AUDIO_MPS, AUDIO_PKTS, &s_ax[i]));
    for (int i = 0; i < AUDIO_XFERS; i++) ESP_ERROR_CHECK(usb_host_transfer_alloc(AUDIO_PKTS * OUT_PKT, AUDIO_PKTS, &s_ox[i]));
    s_in->callback = in_cb;
    s_out->callback = out_cb;
    s_ctrl->callback = ctrl_cb;
    xTaskCreate(host_lib_task, "usb_lib", 4096, NULL, 6, NULL);
    xTaskCreate(client_task, "usb_client", 4096, NULL, 5, NULL);
}

bool usb_link_ready(void) { return s_dev != NULL; }

// The Helix's configuration descriptor, raw (for working out its USB audio interfaces).
size_t usb_link_config_desc(uint8_t *out, size_t cap)
{
    const usb_config_desc_t *c;
    if (!s_dev || usb_host_get_active_config_descriptor(s_dev, &c) != ESP_OK) return 0;
    size_t n = c->wTotalLength < cap ? c->wTotalLength : cap;
    memcpy(out, c, n);
    return n;
}

// Switches the Type-A port's power off and on: the Helix sees the host go away and come back,
// which may clear a wedged editor session without a power cycle of the Helix itself.
bool usb_link_power_cycle(void)
{
    if (s_on_rx) return false; // a client holds the Helix
    ESP_LOGW(TAG, "power-cycling the USB port");
    if (usb_host_lib_set_root_port_power(false) != ESP_OK) return false;
    vTaskDelay(pdMS_TO_TICKS(1500));
    return usb_host_lib_set_root_port_power(true) == ESP_OK;
}
uint8_t *usb_out_buffer(void) { return s_out->data_buffer; }

static bool clear_halt(uint8_t ep)
{
    usb_setup_packet_t *s = (usb_setup_packet_t *)s_ctrl->data_buffer;
    s->bmRequestType = 0x02;   // host-to-device, standard, endpoint
    s->bRequest = 0x01;        // CLEAR_FEATURE
    s->wValue = 0;             // ENDPOINT_HALT
    s->wIndex = ep;
    s->wLength = 0;
    s_ctrl->device_handle = s_dev;
    s_ctrl->bEndpointAddress = 0;
    s_ctrl->num_bytes = sizeof(usb_setup_packet_t);
    xSemaphoreTake(s_ctrl_done, 0);
    if (usb_host_transfer_submit_control(s_client, s_ctrl) != ESP_OK) return false;
    if (xSemaphoreTake(s_ctrl_done, pdMS_TO_TICKS(1000)) != pdTRUE) return false;
    return s_ctrl->status == USB_TRANSFER_STATUS_COMPLETED;
}

static esp_err_t release_iface0(void);

bool usb_session_open(usb_rx_fn on_rx)
{
    if (!s_dev) return false;
    usb_session_failed = false;
    // Claim, release, claim again: fresh pipes on both sides (TonePush found the
    // device otherwise keeps sequence state from the last session).
    if (usb_host_interface_claim(s_client, s_dev, 0, 0) != ESP_OK) {
        // An earlier session that failed to release still holds the endpoints: free them and try once more.
        ESP_LOGW(TAG, "claim failed; releasing a stale claim of interface 0");
        release_iface0();
        if (usb_host_interface_claim(s_client, s_dev, 0, 0) != ESP_OK) { ESP_LOGE(TAG, "claim failed"); return false; }
    }
    esp_err_t rr = usb_host_interface_release(s_client, s_dev, 0);
    if (rr != ESP_OK) ESP_LOGE(TAG, "release (between claims) failed: %s", esp_err_to_name(rr));
    if (usb_host_interface_claim(s_client, s_dev, 0, 0) != ESP_OK) { ESP_LOGE(TAG, "re-claim failed"); return false; }
    if (!clear_halt(EP_OUT) || !clear_halt(EP_IN)) {
        ESP_LOGE(TAG, "clear halt failed");
        usb_host_interface_release(s_client, s_dev, 0);
        return false;
    }
    s_on_rx = on_rx;
    s_reasm_len = 0;
    memset(s_ch, 0, sizeof(s_ch));
    s_reading = true;
    xSemaphoreTake(s_in_stopped, 0);
    s_in->device_handle = s_dev;
    s_in->bEndpointAddress = EP_IN;
    s_in->num_bytes = IN_SIZE;
    if (usb_host_transfer_submit(s_in) != ESP_OK) {
        s_reading = false;
        s_on_rx = NULL;
        usb_host_interface_release(s_client, s_dev, 0);
        return false;
    }
    ESP_LOGI(TAG, "interface 0 claimed, endpoints cleared (IN %d B, free heap %u, DMA largest %u)", IN_SIZE,
             (unsigned)heap_caps_get_free_size(MALLOC_CAP_DEFAULT), (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_DMA));
    return true;
}

int usb_session_write(const uint8_t *data, size_t len, uint32_t timeout_ms)
{
    if (!s_dev || usb_session_failed || len > OUT_MAX) return -1;
    if (data != s_out->data_buffer) memcpy(s_out->data_buffer, data, len);
    note_frames(s_out->data_buffer, len, true);
    s_out->device_handle = s_dev;
    s_out->bEndpointAddress = EP_OUT;
    s_out->num_bytes = len;
    xSemaphoreTake(s_out_done, 0);
    if (usb_host_transfer_submit(s_out) != ESP_OK) return -1;
    if (xSemaphoreTake(s_out_done, pdMS_TO_TICKS(timeout_ms)) != pdTRUE) {
        ESP_LOGW(TAG, "OUT timed out");
        trace_dump();
        led_error();
        usb_host_endpoint_halt(s_dev, EP_OUT);
        usb_host_endpoint_flush(s_dev, EP_OUT);
        xSemaphoreTake(s_out_done, pdMS_TO_TICKS(500));
        usb_host_endpoint_clear(s_dev, EP_OUT);
        return -1;
    }
    return s_out->status == USB_TRANSFER_STATUS_COMPLETED ? 0 : -1;
}

// A burst: several host frames in one message from the client (a long stream
// message, already chunked into 64-byte frames). Each goes out as its own
// transfer, and the next waits until the Helix has acknowledged the data of
// the one before - the pacing that over Wi-Fi would cost a round trip per frame.
int usb_session_write_burst(const uint8_t *buf, size_t n)
{
    size_t pos = 0;
    while (n - pos >= 8) {
        size_t len = buf[pos] | buf[pos + 1] << 8 | buf[pos + 2] << 16, total = (8 + len + 3) & ~(size_t)3;
        if (pos + 8 + len > n || len < 8) return -1;
        if (total > n - pos) total = n - pos;
        uint16_t dst = buf[pos + 4] | buf[pos + 5] << 8, type = buf[pos + 10] << 8 | buf[pos + 11];
        chan_t *c = chan(dst, true);
        uint32_t before = c ? c->peer_ack : 0;
        if (usb_session_write(buf + pos, total, 5000) != 0) return -1;
        if (c && (type & 0x04) && len > 8 && pos + total < n) {
            int64_t give_up = esp_timer_get_time() + 1500000;
            while ((uint32_t)(c->peer_ack - before) < len - 8 && esp_timer_get_time() < give_up && !usb_session_failed) vTaskDelay(1);
        }
        pos += total;
    }
    return pos == n ? 0 : -1;
}

// Stops both editor endpoints and releases interface 0. Release fails while a transfer is pending on
// either endpoint, and a failed release leaves the interface claimed for good (every later claim fails
// with "EP already allocated"), so halt, flush and retry until it goes.
static esp_err_t release_iface0(void)
{
    esp_err_t r = ESP_FAIL;
    for (int i = 0; i < 4 && r != ESP_OK; i++) {
        if (i) vTaskDelay(pdMS_TO_TICKS(50));
        usb_host_endpoint_halt(s_dev, EP_IN); usb_host_endpoint_flush(s_dev, EP_IN);
        usb_host_endpoint_halt(s_dev, EP_OUT); usb_host_endpoint_flush(s_dev, EP_OUT);
        if (i == 0) xSemaphoreTake(s_in_stopped, pdMS_TO_TICKS(1000));
        usb_host_endpoint_clear(s_dev, EP_IN); usb_host_endpoint_clear(s_dev, EP_OUT);
        r = usb_host_interface_release(s_client, s_dev, 0);
        if (r != ESP_OK) ESP_LOGW(TAG, "release attempt %d failed: %s", i + 1, esp_err_to_name(r));
    }
    return r;
}

void usb_session_close(void)
{
    if (s_on_rx == NULL) return;
    if (s_dev && !usb_session_failed) {
        int n = close_left_open();
        if (n) { ESP_LOGW(TAG, "client left %d channel(s) open; closed them for it", n); vTaskDelay(pdMS_TO_TICKS(300)); }
    }
    // The IN callback runs in the client task: one that saw s_reading still true may be resubmitting right
    // now. Give it time to finish, so the halt and flush below catch that transfer too.
    s_reading = false;
    vTaskDelay(pdMS_TO_TICKS(20));
    if (s_dev && release_iface0() != ESP_OK) ESP_LOGE(TAG, "release failed");
    s_on_rx = NULL;
    ESP_LOGI(TAG, "interface 0 released");
}
