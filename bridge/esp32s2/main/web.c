// Web front end: serves the editor from the www SPIFFS partition and carries
// the USB session over a WebSocket at /ws (one binary message per transfer).
#include <string.h>
#include <stdio.h>
#include <sys/stat.h>
#include <unistd.h>
#include "esp_log.h"
#include "esp_http_server.h"
#include "esp_spiffs.h"
#include "bridge.h"

static const char *TAG = "web";
static httpd_handle_t s_server;
static volatile int s_ws_fd = -1;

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

static void on_close(httpd_handle_t hd, int fd)
{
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

static esp_err_t ws_handler(httpd_req_t *req)
{
    int fd = httpd_req_to_sockfd(req);
    if (req->method == HTTP_GET) {
        // The handshake: this socket takes the Helix, or is told why not and closed.
        if (bridge_begin(OWNER_WS)) s_ws_fd = fd;
        else httpd_queue_work(s_server, send_busy, (void *)fd);
        return ESP_OK;
    }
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

void web_start(void)
{
    esp_vfs_spiffs_conf_t fs = { .base_path = "/www", .partition_label = "www", .max_files = 4, .format_if_mount_failed = false };
    if (esp_vfs_spiffs_register(&fs) != ESP_OK) ESP_LOGE(TAG, "www partition not mounted; the editor page is missing");

    httpd_config_t cfg = HTTPD_DEFAULT_CONFIG();
    cfg.stack_size = 6144;
    cfg.uri_match_fn = httpd_uri_match_wildcard;
    cfg.close_fn = on_close;
    cfg.lru_purge_enable = true;
    cfg.max_open_sockets = 4;
    if (httpd_start(&s_server, &cfg) != ESP_OK) { ESP_LOGE(TAG, "HTTP server failed to start"); return; }
    httpd_uri_t ws = { .uri = "/ws", .method = HTTP_GET, .handler = ws_handler, .is_websocket = true };
    httpd_uri_t files = { .uri = "/*", .method = HTTP_GET, .handler = file_handler };
    httpd_register_uri_handler(s_server, &ws);
    httpd_register_uri_handler(s_server, &files);
    ESP_LOGI(TAG, "editor at http://helixbridge.local/");
}
