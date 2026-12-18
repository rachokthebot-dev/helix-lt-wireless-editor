// hxbridge: Helix LT over Wi-Fi. Two front ends share one USB session:
//  - TCP 7349, framing [u32 LE length][bytes] per USB transfer (hxcli, hxrelay clients)
//  - the web editor on http://helixbridge.local, one WebSocket binary message per transfer
#include <string.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/semphr.h"
#include "freertos/message_buffer.h"
#include "esp_log.h"
#include "nvs_flash.h"
#include "esp_heap_caps.h"
#include "lwip/sockets.h"
#include "bridge.h"

static const char *TAG = "bridge";

static MessageBufferHandle_t s_rx;   // USB IN transfers waiting for the client: [session id][bytes]
static SemaphoreHandle_t s_lock;
static volatile int s_owner = OWNER_NONE;
static volatile int s_sock = -1;     // TCP client while OWNER_TCP
static volatile uint8_t s_session;   // drops stale IN data from a previous client

int bridge_owner(void) { return s_owner; }

void bridge_kick(void)
{
    if (s_owner == OWNER_TCP) { int fd = s_sock; if (fd >= 0) shutdown(fd, SHUT_RDWR); }
    else if (s_owner == OWNER_WS) web_kick();
}

static void on_usb_rx(const uint8_t *data, size_t len)
{
    static uint8_t tmp[1 + 4096];
    if (len > 4096) { ESP_LOGE(TAG, "IN frame of %u bytes is too large", (unsigned)len); usb_session_failed = true; bridge_kick(); return; }
    led_activity();
    tmp[0] = s_session;
    memcpy(tmp + 1, data, len);
    if (xMessageBufferSend(s_rx, tmp, len + 1, 0) != len + 1) {
        led_error();
        ESP_LOGE(TAG, "IN data dropped (%u bytes): client too slow", (unsigned)len);
        usb_session_failed = true;
        bridge_kick();
    }
}

bool bridge_begin(int owner)
{
    bool ok = false;
    xSemaphoreTake(s_lock, portMAX_DELAY);
    if (s_owner != OWNER_NONE) ESP_LOGW(TAG, "client refused: the Helix is in use by another client");
    else if (!usb_link_ready()) ESP_LOGW(TAG, "client refused: no Helix on USB");
    else {
        s_session++;
        if (usb_session_open(on_usb_rx)) { s_owner = owner; ok = true; }
    }
    xSemaphoreGive(s_lock);
    if (ok) led_client(true);
    if (ok) ESP_LOGI(TAG, "%s client connected; Helix claimed", owner == OWNER_WS ? "web" : "TCP");
    return ok;
}

void bridge_end(int owner)
{
    xSemaphoreTake(s_lock, portMAX_DELAY);
    if (s_owner == owner) {
        s_owner = OWNER_NONE;
        led_client(false);
        usb_session_close();
        ESP_LOGI(TAG, "%s client gone; Helix released", owner == OWNER_WS ? "web" : "TCP");
    }
    xSemaphoreGive(s_lock);
}

static bool send_all(int fd, const uint8_t *p, size_t n)
{
    while (n) {
        int w = send(fd, p, n, 0);
        if (w <= 0) return false;
        p += w; n -= w;
    }
    return true;
}

static bool recv_all(int fd, uint8_t *p, size_t n)
{
    while (n) {
        int r = recv(fd, p, n, 0);
        if (r <= 0) return false;
        p += r; n -= r;
    }
    return true;
}

// USB IN -> whichever client holds the session.
static void tx_task(void *arg)
{
    static uint8_t buf[4 + 1 + 4096];
    while (1) {
        size_t n = xMessageBufferReceive(s_rx, buf + 3, sizeof(buf) - 3, portMAX_DELAY);
        if (n == 0 || buf[3] != s_session) continue;
        uint32_t len = n - 1;
        if (s_owner == OWNER_WS) {
            web_send(buf + 4, len);
        } else if (s_owner == OWNER_TCP) {
            int fd = s_sock;
            if (fd < 0) continue;
            buf[0] = len; buf[1] = len >> 8; buf[2] = len >> 16; buf[3] = len >> 24;
            if (!send_all(fd, buf, len + 4)) shutdown(fd, SHUT_RDWR);
        }
    }
}

static void serve_tcp(int fd)
{
    s_sock = fd;
    if (!bridge_begin(OWNER_TCP)) { s_sock = -1; return; }
    unsigned writes = 0;
    uint8_t head[4];
    while (recv_all(fd, head, 4)) {
        uint32_t n = head[0] | head[1] << 8 | head[2] << 16 | (uint32_t)head[3] << 24;
        static uint8_t burst[BURST_MAX];
        if (n > BURST_MAX) { ESP_LOGE(TAG, "message of %lu bytes is too large", (unsigned long)n); break; }
        uint8_t *out = n > 64 ? burst : usb_out_buffer();
        if (!recv_all(fd, out, n)) break;
        if (n && (n > 64 ? usb_session_write_burst(out, n) : usb_session_write(out, n, 5000)) != 0) { ESP_LOGE(TAG, "USB write failed"); break; }
        writes++;
        if (usb_session_failed) break;
    }
    bridge_end(OWNER_TCP);
    s_sock = -1;
    ESP_LOGI(TAG, "TCP session ended after %u writes", writes);
}

static void tcp_task(void *arg)
{
    int ls = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    int one = 1;
    setsockopt(ls, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
    struct sockaddr_in a = { .sin_family = AF_INET, .sin_port = htons(BRIDGE_PORT), .sin_addr.s_addr = htonl(INADDR_ANY) };
    if (bind(ls, (struct sockaddr *)&a, sizeof(a)) != 0 || listen(ls, 1) != 0) {
        ESP_LOGE(TAG, "cannot listen on %d", BRIDGE_PORT);
        vTaskDelete(NULL);
    }
    ESP_LOGI(TAG, "listening on port %d", BRIDGE_PORT);
    while (1) {
        int fd = accept(ls, NULL, NULL);
        if (fd < 0) continue;
        setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));
        // A client that vanishes without closing must not hold the Helix:
        // drop it after ~10 s of unanswered keepalives.
        int idle = 4, intvl = 2, cnt = 3;
        setsockopt(fd, SOL_SOCKET, SO_KEEPALIVE, &one, sizeof(one));
        setsockopt(fd, IPPROTO_TCP, TCP_KEEPIDLE, &idle, sizeof(idle));
        setsockopt(fd, IPPROTO_TCP, TCP_KEEPINTVL, &intvl, sizeof(intvl));
        setsockopt(fd, IPPROTO_TCP, TCP_KEEPCNT, &cnt, sizeof(cnt));
        serve_tcp(fd);
        close(fd);
    }
}

void app_main(void)
{
    esp_err_t r = nvs_flash_init();
    if (r == ESP_ERR_NVS_NO_FREE_PAGES || r == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        nvs_flash_erase();
        nvs_flash_init();
    }
    web_log_start();
    led_start();
    s_lock = xSemaphoreCreateMutex();
    s_rx = xMessageBufferCreate(12 * 1024);
    usb_link_start();
    wifi_start();
    xTaskCreate(tx_task, "tx", 4096, NULL, 5, NULL);
    xTaskCreate(tcp_task, "tcp_srv", 4096, NULL, 5, NULL);
    web_start();
    ota_confirm_start();
    ESP_LOGI(TAG, "ready; free heap %u, largest DMA block %u", (unsigned)heap_caps_get_free_size(MALLOC_CAP_DEFAULT),
             (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_DMA));
}
