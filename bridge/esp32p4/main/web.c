// Web front end: serves the editor from the www SPIFFS partition and carries
// the USB session over a WebSocket at /ws (one binary message per transfer).
#include <string.h>
#include <stdio.h>
#include <sys/stat.h>
#include <unistd.h>
#include "esp_log.h"
#include "esp_http_server.h"
#include "esp_spiffs.h"
#include "esp_timer.h"
#include "esp_system.h"
#include "esp_app_desc.h"
#include "esp_log.h"
#include "bridge.h"

void web_log_start(void);

static const char *TAG = "web";
static httpd_handle_t s_server;
static volatile int s_ws_fd = -1;

// The last few KB of the bridge's log, readable at /log when no serial cable is attached.
#define LOG_RING 6144
static char s_log[LOG_RING];
static size_t s_log_len, s_log_head; // bytes held, next write position
static portMUX_TYPE s_log_mux = portMUX_INITIALIZER_UNLOCKED;
static vprintf_like_t s_prev_log;

static int log_hook(const char *fmt, va_list ap)
{
    char line[200];
    va_list copy;
    va_copy(copy, ap);
    int n = vsnprintf(line, sizeof(line), fmt, copy);
    va_end(copy);
    if (n > 0) {
        if (n > (int)sizeof(line) - 1) n = sizeof(line) - 1;
        portENTER_CRITICAL(&s_log_mux);
        for (int i = 0; i < n; i++) { s_log[s_log_head] = line[i]; s_log_head = (s_log_head + 1) % LOG_RING; }
        s_log_len = s_log_len + n > LOG_RING ? LOG_RING : s_log_len + n;
        portEXIT_CRITICAL(&s_log_mux);
    }
    return s_prev_log ? s_prev_log(fmt, ap) : 0;
}

static esp_err_t log_handler(httpd_req_t *req)
{
    static char copy[LOG_RING];
    portENTER_CRITICAL(&s_log_mux);
    size_t len = s_log_len, start = (s_log_head + LOG_RING - len) % LOG_RING;
    for (size_t i = 0; i < len; i++) copy[i] = s_log[(start + i) % LOG_RING];
    portEXIT_CRITICAL(&s_log_mux);
    httpd_resp_set_type(req, "text/plain; charset=utf-8");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_send(req, copy, len);
}

static esp_err_t usb_reset_handler(httpd_req_t *req)
{
    bool ok = usb_link_power_cycle();
    httpd_resp_set_type(req, "text/plain");
    if (!ok) httpd_resp_set_status(req, "409 Conflict");
    return httpd_resp_sendstr(req, ok ? "USB port power-cycled\n" : "busy: a client holds the Helix\n");
}

static esp_err_t audio_dump_handler(httpd_req_t *req)
{
    static uint8_t buf[32 * 224];
    size_t n = usb_link_audio_dump(buf, sizeof(buf));
    httpd_resp_set_type(req, "application/octet-stream");
    return httpd_resp_send(req, (const char *)buf, n);
}

static esp_err_t usb_desc_handler(httpd_req_t *req)
{
    static uint8_t buf[4096];
    size_t n = usb_link_config_desc(buf, sizeof(buf));
    httpd_resp_set_type(req, "application/octet-stream");
    if (!n) httpd_resp_set_status(req, "404 Not Found");
    return httpd_resp_send(req, (const char *)buf, n);
}

static esp_err_t status_redirect(httpd_req_t *req)
{
    httpd_resp_set_status(req, "302 Found");
    httpd_resp_set_hdr(req, "Location", "/status.html");
    return httpd_resp_send(req, NULL, 0);
}

static esp_err_t status_handler(httpd_req_t *req)
{
    char body[900], audio[420];
    usb_link_audio_stats(audio, sizeof(audio));
    int owner = bridge_owner();
    const esp_app_desc_t *app = esp_app_get_description();  // version = git describe at build time
    snprintf(body, sizeof(body),
             "{\"audio\":%s,\"version\":\"%s\",\"slot\":\"%s\",\"trial\":%s,\"built\":\"%s %s\",\"uptime_s\":%lld,\"network\":\"%s\",\"ip\":\"%s\",\"helix\":%s,\"client\":\"%s\",\"reamp\":2,\"free_heap\":%u}",
             audio, app->version, ota_slot(), ota_on_trial() ? "true" : "false", app->date, app->time, (long long)(esp_timer_get_time() / 1000000), wifi_state(), wifi_ip(), usb_link_ready() ? "true" : "false",
             owner == OWNER_WS ? "web" : owner == OWNER_TCP ? "tcp" : "none", (unsigned)esp_get_free_heap_size());
    httpd_resp_set_type(req, "application/json");
    httpd_resp_set_hdr(req, "Cache-Control", "no-store");
    return httpd_resp_send(req, body, HTTPD_RESP_USE_STRLEN);
}

void web_send(const uint8_t *data, size_t len)
{
    int fd = s_ws_fd;
    if (fd < 0) return;
    httpd_ws_frame_t f = { .final = true, .type = HTTPD_WS_TYPE_BINARY, .payload = (uint8_t *)data, .len = len };
    if (httpd_ws_send_frame_async(s_server, fd, &f) != ESP_OK) web_kick();
}

void web_kick(void)
{
    int fd = s_ws_fd;
    if (fd >= 0) httpd_sess_trigger_close(s_server, fd);
}

// ---- /meter: loudness readings, one small JSON text frame per 100 ms, to every listener ----
#define METER_MAX 3
static volatile int s_meter_fd[METER_MAX] = { -1, -1, -1 };

void web_meter_send(const char *json, size_t len)
{
    for (int i = 0; i < METER_MAX; i++) {
        int fd = s_meter_fd[i];
        if (fd < 0) continue;
        httpd_ws_frame_t f = { .final = true, .type = HTTPD_WS_TYPE_TEXT, .payload = (uint8_t *)json, .len = len };
        if (httpd_ws_send_frame_async(s_server, fd, &f) != ESP_OK) s_meter_fd[i] = -1;
    }
}

static esp_err_t meter_opened(httpd_req_t *req)
{
    int fd = httpd_req_to_sockfd(req);
    for (int i = 0; i < METER_MAX; i++) if (s_meter_fd[i] < 0) { s_meter_fd[i] = fd; return ESP_OK; }
    return ESP_FAIL; // full: the server closes it
}

static esp_err_t meter_handler(httpd_req_t *req)
{
    if (req->method == HTTP_GET) return ESP_OK;
    httpd_ws_frame_t f = { 0 };
    uint8_t scratch[64];
    if (httpd_ws_recv_frame(req, &f, 0) != ESP_OK) return ESP_FAIL;   // listeners send nothing; drain and ignore
    if (f.len > sizeof(scratch)) return ESP_FAIL;
    f.payload = scratch;
    return f.len ? httpd_ws_recv_frame(req, &f, f.len) : ESP_OK;
}

static void on_close(httpd_handle_t hd, int fd)
{
    for (int i = 0; i < METER_MAX; i++) if (s_meter_fd[i] == fd) s_meter_fd[i] = -1;
    if (fd == s_ws_fd) {
        s_ws_fd = -1;
        bridge_end(OWNER_WS);
    }
    close(fd);
}

static void send_busy(void *arg)
{
    int fd = (int)arg;
    const char *msg = bridge_owner() != OWNER_NONE ? "busy" : "nohelix";
    httpd_ws_frame_t f = { .final = true, .type = HTTPD_WS_TYPE_TEXT, .payload = (uint8_t *)msg, .len = strlen(msg) };
    httpd_ws_send_frame_async(s_server, fd, &f);
    httpd_sess_trigger_close(s_server, fd);
}

// After the handshake: this socket takes the Helix, or is told why not and closed.
// (ESP-IDF 5.5.6 no longer calls the URI handler for the handshake itself.)
static esp_err_t ws_opened(httpd_req_t *req)
{
    int fd = httpd_req_to_sockfd(req);
    if (bridge_begin(OWNER_WS)) s_ws_fd = fd;
    else httpd_queue_work(s_server, send_busy, (void *)fd);
    return ESP_OK;
}

static esp_err_t ws_handler(httpd_req_t *req)
{
    int fd = httpd_req_to_sockfd(req);
    if (req->method == HTTP_GET) return ESP_OK;
    httpd_ws_frame_t f = { 0 };
    if (httpd_ws_recv_frame(req, &f, 0) != ESP_OK) return ESP_FAIL;
    if (f.len > BURST_MAX) { ESP_LOGE(TAG, "message of %u bytes is too large", (unsigned)f.len); return ESP_FAIL; }
    static uint8_t scratch[64], burst[BURST_MAX];
    bool ours = fd == s_ws_fd && f.type == HTTPD_WS_TYPE_BINARY;
    f.payload = !ours ? scratch : f.len > 64 ? burst : usb_out_buffer();
    if (!ours && f.len > sizeof(scratch)) return ESP_FAIL;
    if (f.len && httpd_ws_recv_frame(req, &f, f.len) != ESP_OK) return ESP_FAIL;
    if (ours && f.len && (f.len > 64 ? usb_session_write_burst(f.payload, f.len) : usb_session_write(f.payload, f.len, 5000)) != 0) {
        ESP_LOGE(TAG, "USB write failed");
        return ESP_FAIL; // closes the socket, which releases the Helix
    }
    return ESP_OK;
}

static const char *mime(const char *path)
{
    const char *ext = strrchr(path, '.');
    if (!ext) return "application/octet-stream";
    if (!strcmp(ext, ".html")) return "text/html; charset=utf-8";
    if (!strcmp(ext, ".js")) return "text/javascript; charset=utf-8";
    if (!strcmp(ext, ".css")) return "text/css; charset=utf-8";
    if (!strcmp(ext, ".json")) return "application/json";
    if (!strcmp(ext, ".svg")) return "image/svg+xml";
    if (!strcmp(ext, ".png")) return "image/png";
    return "application/octet-stream";
}

static esp_err_t file_handler(httpd_req_t *req)
{
    char path[300];
    const char *uri = req->uri;
    size_t ulen = strcspn(uri, "?#");
    if (ulen == 1 && uri[0] == '/') { uri = "/index.html"; ulen = strlen(uri); }
    if (ulen > 200 || strstr(uri, "..")) return httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "bad path");
    // Files are stored gzipped (name.ext.gz); serve those with Content-Encoding: gzip.
    snprintf(path, sizeof(path), "/www%.*s.gz", (int)ulen, uri);
    struct stat st;
    bool gz = stat(path, &st) == 0;
    if (!gz) {
        snprintf(path, sizeof(path), "/www%.*s", (int)ulen, uri);
        if (stat(path, &st) != 0) return httpd_resp_send_err(req, HTTPD_404_NOT_FOUND, "not found");
    }
    FILE *f = fopen(path, "rb");
    if (!f) return httpd_resp_send_err(req, HTTPD_500_INTERNAL_SERVER_ERROR, "cannot open");
    char ctype_path[210];
    snprintf(ctype_path, sizeof(ctype_path), "%.*s", (int)ulen, uri);
    httpd_resp_set_type(req, mime(ctype_path));
    if (gz) httpd_resp_set_hdr(req, "Content-Encoding", "gzip");
    httpd_resp_set_hdr(req, "Cache-Control", "no-cache");
    static char buf[2048];
    size_t n;
    while ((n = fread(buf, 1, sizeof(buf), f)) > 0) {
        if (httpd_resp_send_chunk(req, buf, n) != ESP_OK) { fclose(f); return ESP_FAIL; }
    }
    fclose(f);
    return httpd_resp_send_chunk(req, NULL, 0);
}

/** Mounts the editor's files at /www (also after ota.c rewrote the partition). */
bool web_mount_www(void)
{
    esp_vfs_spiffs_conf_t fs = { .base_path = "/www", .partition_label = "www", .max_files = 4, .format_if_mount_failed = false };
    if (esp_vfs_spiffs_register(&fs) == ESP_OK) return true;
    ESP_LOGE(TAG, "www partition not mounted; the editor page is missing");
    return false;
}
void web_unmount_www(void) { esp_vfs_spiffs_unregister("www"); }
bool web_up(void) { return s_server != NULL; }

void web_start(void)
{
    web_mount_www();

    httpd_config_t cfg = HTTPD_DEFAULT_CONFIG();
    cfg.stack_size = 6144;
    cfg.uri_match_fn = httpd_uri_match_wildcard;
    cfg.close_fn = on_close;
    cfg.lru_purge_enable = true;
    cfg.max_open_sockets = 7;
    cfg.max_uri_handlers = 16;
    if (httpd_start(&s_server, &cfg) != ESP_OK) { ESP_LOGE(TAG, "HTTP server failed to start"); return; }
    httpd_uri_t ws = { .uri = "/ws", .method = HTTP_GET, .handler = ws_handler, .is_websocket = true, .ws_post_handshake_cb = ws_opened };
    httpd_uri_t files = { .uri = "/*", .method = HTTP_GET, .handler = file_handler };
    httpd_register_uri_handler(s_server, &ws);
    httpd_uri_t meter = { .uri = "/meter", .method = HTTP_GET, .handler = meter_handler, .is_websocket = true, .ws_post_handshake_cb = meter_opened };
    httpd_register_uri_handler(s_server, &meter);
    httpd_uri_t logu = { .uri = "/log", .method = HTTP_GET, .handler = log_handler };
    httpd_uri_t stat = { .uri = "/status.json", .method = HTTP_GET, .handler = status_handler };
    httpd_uri_t adump = { .uri = "/audio-dump", .method = HTTP_GET, .handler = audio_dump_handler };
    httpd_register_uri_handler(s_server, &adump);
    httpd_uri_t usbdesc = { .uri = "/usb-desc", .method = HTTP_GET, .handler = usb_desc_handler };
    httpd_register_uri_handler(s_server, &usbdesc);
    httpd_uri_t usbreset = { .uri = "/usb-reset", .method = HTTP_POST, .handler = usb_reset_handler };
    httpd_register_uri_handler(s_server, &usbreset);
    httpd_uri_t statpage = { .uri = "/status", .method = HTTP_GET, .handler = status_redirect };
    httpd_register_uri_handler(s_server, &statpage);
    httpd_register_uri_handler(s_server, &logu);
    httpd_register_uri_handler(s_server, &stat);
    ota_register(s_server);
    reamp_register(s_server);
    httpd_register_uri_handler(s_server, &files);
    ESP_LOGI(TAG, "editor at http://helixbridge.local/");
}

/** Starts copying log output into the /log ring; call first thing at boot. */
void web_log_start(void) { s_prev_log = esp_log_set_vprintf(log_hook); }
