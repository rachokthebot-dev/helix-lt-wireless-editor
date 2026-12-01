// USB host side: finds the Helix, and per TCP session claims interface 0,
// clears both endpoint halts, keeps one IN transfer in flight and does
// blocking OUT writes. Mirrors HelixUSB/LibUSBPipe.swift.
#include <string.h>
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
    s_in->callback = in_cb;
    s_out->callback = out_cb;
    s_ctrl->callback = ctrl_cb;
    xTaskCreate(host_lib_task, "usb_lib", 4096, NULL, 6, NULL);
    xTaskCreate(client_task, "usb_client", 4096, NULL, 5, NULL);
}

bool usb_link_ready(void) { return s_dev != NULL; }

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

bool usb_session_open(usb_rx_fn on_rx)
{
    if (!s_dev) return false;
    usb_session_failed = false;
    // Claim, release, claim again: fresh pipes on both sides (TonePush found the
    // device otherwise keeps sequence state from the last session).
    if (usb_host_interface_claim(s_client, s_dev, 0, 0) != ESP_OK) { ESP_LOGE(TAG, "claim failed"); return false; }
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

void usb_session_close(void)
{
    if (s_on_rx == NULL) return;
    if (s_dev && !usb_session_failed) {
        int n = close_left_open();
        if (n) { ESP_LOGW(TAG, "client left %d channel(s) open; closed them for it", n); vTaskDelay(pdMS_TO_TICKS(300)); }
    }
    s_reading = false;
    if (s_dev && !usb_session_failed) {
        usb_host_endpoint_halt(s_dev, EP_IN);
        usb_host_endpoint_flush(s_dev, EP_IN);
    }
    xSemaphoreTake(s_in_stopped, pdMS_TO_TICKS(1000));
    if (s_dev) {
        usb_host_endpoint_clear(s_dev, EP_IN);
        esp_err_t r = usb_host_interface_release(s_client, s_dev, 0);
        if (r != ESP_OK) ESP_LOGE(TAG, "release failed: %s", esp_err_to_name(r));
    }
    s_on_rx = NULL;
    ESP_LOGI(TAG, "interface 0 released");
}
