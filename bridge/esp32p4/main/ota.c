// Over-the-air updates through the web server, and confirming a new firmware after it boots.
//
//   POST /ota       a firmware image (build/hxbridge_p4.bin): written to the app slot not running,
//                   which then boots on trial; the bridge restarts.
//   POST /ota-www   the editor's files (build/www.bin, the whole www partition).
//
// Both need the headers X-OTA-Key (OTA_PASSWORD from secrets.h) and X-SHA256 (hex SHA-256 of the
// body). The body is received whole into PSRAM and checked before anything is written to flash, so
// a broken upload changes nothing. ota.sh in the project folder sends both.
//
// A new firmware is on trial until it has had its network and web server up for CONFIRM_AFTER;
// if that hasn't happened within TRIAL, it restarts and the bootloader goes back to the previous one
// (CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE). A crash or hang before then has the same effect.
#include "esp_wifi.h"
#include <string.h>
#include <sys/stat.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_log.h"
#include "esp_heap_caps.h"
#include "esp_ota_ops.h"
#include "esp_partition.h"
#include "esp_http_server.h"
#include "esp_spiffs.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "mbedtls/sha256.h"
#include "bridge.h"
#include "secrets.h"

static const char *TAG = "ota";
static volatile bool s_busy;

#define CONFIRM_AFTER_US (10 * 1000000LL)
#define TRIAL_US         (90 * 1000000LL)

bool ota_on_trial(void)
{
    esp_ota_img_states_t st;
    return esp_ota_get_state_partition(esp_ota_get_running_partition(), &st) == ESP_OK && st == ESP_OTA_IMG_PENDING_VERIFY;
}
const char *ota_slot(void) { const esp_partition_t *p = esp_ota_get_running_partition(); return p ? p->label : "?"; }

static bool authorised(httpd_req_t *req)
{
#ifdef OTA_PASSWORD
    char key[96];
    if (httpd_req_get_hdr_value_str(req, "X-OTA-Key", key, sizeof(key)) != ESP_OK) return false;
    const char *want = OTA_PASSWORD;
    size_t n = strlen(want);
    if (n < 8 || strlen(key) != n) return false;
    unsigned char diff = 0;
    for (size_t i = 0; i < n; i++) diff |= (unsigned char)(key[i] ^ want[i]);
    return diff == 0;
#else
    return false;   // no OTA_PASSWORD in secrets.h: updates over the network are off
#endif
}

static int hexval(char c) { return c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1; }

static bool wanted_sha(httpd_req_t *req, uint8_t out[32])
{
    char hex[72];
    if (httpd_req_get_hdr_value_str(req, "X-SHA256", hex, sizeof(hex)) != ESP_OK || strlen(hex) != 64) return false;
    for (int i = 0; i < 32; i++) {
        int hi = hexval(hex[2 * i]), lo = hexval(hex[2 * i + 1]);
        if (hi < 0 || lo < 0) return false;
        out[i] = hi << 4 | lo;
    }
    return true;
}

static esp_err_t reply(httpd_req_t *req, const char *status, const char *msg)
{
    if (strncmp(status, "200", 3)) ESP_LOGW(TAG, "%s", msg); else ESP_LOGI(TAG, "%s", msg);
    httpd_resp_set_status(req, status);
    httpd_resp_set_type(req, "text/plain");
    return httpd_resp_sendstr(req, msg);
}

/** Receives the whole body into PSRAM and checks its SHA-256. Returns the buffer (caller frees) or NULL with *err set. */
static uint8_t *receive(httpd_req_t *req, size_t max, const char **err)
{
    size_t len = req->content_len;
    if (len == 0 || len > max) { *err = "400 Bad Request"; return NULL; }
    uint8_t want[32], got[32];
    if (!wanted_sha(req, want)) { *err = "400 Bad Request"; return NULL; }
    uint8_t *buf = heap_caps_malloc(len, MALLOC_CAP_SPIRAM);
    if (!buf) { *err = "507 Insufficient Storage"; return NULL; }
    size_t off = 0;
    int timeouts = 0;
    while (off < len) {
        int r = httpd_req_recv(req, (char *)buf + off, len - off > 16384 ? 16384 : len - off);
        if (r == HTTPD_SOCK_ERR_TIMEOUT && ++timeouts < 10) continue;
        if (r <= 0) { free(buf); *err = "408 Request Timeout"; return NULL; }
        timeouts = 0;
        off += r;
    }
    mbedtls_sha256(buf, len, got, 0);
    if (memcmp(got, want, 32)) { free(buf); *err = "422 Unprocessable Content"; return NULL; }
    return buf;
}

// esp_wifi_remote registers esp_wifi_stop as a shutdown handler; it waits on an RPC to the C6 that can
// hang for about a minute. The P4 resets the C6 on every boot anyway, so skip it.
static void restart_task(void *arg)
{
    vTaskDelay(pdMS_TO_TICKS(800));
    esp_unregister_shutdown_handler((shutdown_handler_t)esp_wifi_stop);
    usb_link_audio_quiesce();
    esp_restart();
}

static esp_err_t ota_app_handler(httpd_req_t *req)
{
    if (!authorised(req)) return reply(req, "403 Forbidden", "wrong or missing X-OTA-Key\n");
    if (s_busy) return reply(req, "409 Conflict", "another update is running\n");
    const esp_partition_t *slot = esp_ota_get_next_update_partition(NULL);
    if (!slot) return reply(req, "500 Internal Server Error", "no second app slot: flash the OTA partition table over USB once\n");
    s_busy = true;
    const char *why = NULL;
    uint8_t *img = receive(req, slot->size, &why);
    if (!img) {
        s_busy = false;
        return reply(req, why, !strncmp(why, "422", 3) ? "checksum mismatch: the file was damaged on the way; nothing was written\n"
                              : !strncmp(why, "400", 3) ? "empty or too large, or no X-SHA256; nothing was written\n"
                              : "upload failed; nothing was written\n");
    }
    esp_ota_handle_t h;
    esp_err_t r = esp_ota_begin(slot, req->content_len, &h);
    if (r == ESP_OK) r = esp_ota_write(h, img, req->content_len);
    if (r == ESP_OK) r = esp_ota_end(h);          // checks the image: format, chip, its own checksum
    else esp_ota_abort(h);
    free(img);
    if (r == ESP_OK) r = esp_ota_set_boot_partition(slot);
    s_busy = false;
    if (r != ESP_OK) {
        char msg[120];
        snprintf(msg, sizeof(msg), "not a valid firmware for this board (%s); still running the current one\n", esp_err_to_name(r));
        return reply(req, "422 Unprocessable Content", msg);
    }
    char msg[120];
    snprintf(msg, sizeof(msg), "firmware written to %s; restarting into it on trial\n", slot->label);
    reply(req, "200 OK", msg);
    xTaskCreate(restart_task, "ota_restart", 2048, NULL, 5, NULL);
    return ESP_OK;
}

static esp_err_t ota_www_handler(httpd_req_t *req)
{
    if (!authorised(req)) return reply(req, "403 Forbidden", "wrong or missing X-OTA-Key\n");
    if (s_busy) return reply(req, "409 Conflict", "another update is running\n");
    const esp_partition_t *part = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_DATA_SPIFFS, "www");
    if (!part) return reply(req, "500 Internal Server Error", "no www partition\n");
    // build/www.bin is an image of the whole partition
    if (req->content_len != part->size) {
        char msg[120];
        snprintf(msg, sizeof(msg), "expected the whole www partition (%u bytes), got %u; nothing was written\n", (unsigned)part->size, (unsigned)req->content_len);
        return reply(req, "400 Bad Request", msg);
    }
    s_busy = true;
    const char *why = NULL;
    uint8_t *img = receive(req, part->size, &why);
    if (!img) { s_busy = false; return reply(req, why, !strncmp(why, "422", 3) ? "checksum mismatch: nothing was written\n" : "upload failed; nothing was written\n"); }
    web_unmount_www();
    esp_err_t r = esp_partition_erase_range(part, 0, part->size);
    if (r == ESP_OK) r = esp_partition_write(part, 0, img, part->size);
    free(img);
    bool mounted = web_mount_www();
    struct stat st;
    bool page = mounted && stat("/www/index.html.gz", &st) == 0;
    s_busy = false;
    if (r != ESP_OK || !page) return reply(req, "500 Internal Server Error", "writing the editor's files failed; upload www.bin again\n");
    return reply(req, "200 OK", "editor files updated; open pages reload themselves\n");
}

void ota_register(httpd_handle_t server)
{
    httpd_uri_t app = { .uri = "/ota", .method = HTTP_POST, .handler = ota_app_handler };
    httpd_uri_t www = { .uri = "/ota-www", .method = HTTP_POST, .handler = ota_www_handler };
    httpd_register_uri_handler(server, &app);
    httpd_register_uri_handler(server, &www);
#ifndef OTA_PASSWORD
    ESP_LOGW(TAG, "no OTA_PASSWORD in secrets.h: updates over the network are off");
#endif
}

// A firmware on trial confirms itself once its network and web server have been up for a while.
static void confirm_task(void *arg)
{
    const esp_partition_t *run = esp_ota_get_running_partition();
    esp_ota_img_states_t st;
    if (esp_ota_get_state_partition(run, &st) != ESP_OK || st != ESP_OTA_IMG_PENDING_VERIFY) vTaskDelete(NULL);
    ESP_LOGW(TAG, "new firmware on trial in %s: it confirms itself once the network has been up for %lld s", run->label, CONFIRM_AFTER_US / 1000000);
    int64_t start = esp_timer_get_time(), up_since = 0;
    while (esp_timer_get_time() - start < TRIAL_US) {
        int64_t now = esp_timer_get_time();
        bool up = strcmp(wifi_state(), "joining") != 0 && web_up();
        if (!up) up_since = 0;
        else if (!up_since) up_since = now;
        else if (now - up_since >= CONFIRM_AFTER_US) {
            esp_ota_mark_app_valid_cancel_rollback();
            ESP_LOGI(TAG, "new firmware in %s confirmed", run->label);
            vTaskDelete(NULL);
        }
        vTaskDelay(pdMS_TO_TICKS(200));
    }
    ESP_LOGE(TAG, "new firmware didn't get its network up in %lld s: going back to the previous one", TRIAL_US / 1000000);
    vTaskDelay(pdMS_TO_TICKS(200));
    esp_unregister_shutdown_handler((shutdown_handler_t)esp_wifi_stop); // see restart_task
    usb_link_audio_quiesce();
    esp_ota_mark_app_invalid_rollback_and_reboot();
}

void ota_confirm_start(void) { xTaskCreate(confirm_task, "ota_confirm", 3072, NULL, 3, NULL); }
