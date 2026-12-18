// POST /reamp: play audio into the Helix over USB while recording what comes back, for tone matching.
//
//   body:   mono 48 kHz float32 little-endian samples (may be empty: record only, e.g. the DI)
//   query:  out=N     USB playback pair to play into, 1-based first channel: 1 = USB 1/2, 3 = USB 3/4 (default 3)
//           rec=N     capture channel to record, 1-based: 1 = USB 1 (the Helix's output), 7 = the DI (default 1)
//           tail=MS   keep recording this long after the body ends (default 1000; reverb and delay tails)
//           seconds=S record length when the body is empty (default 15)
//   reply:  mono 48 kHz float32 little-endian, the recorded channel. 409 if busy, 503 without Helix audio.
#include <stdlib.h>
#include <string.h>
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "bridge.h"

static const char *TAG = "reamp";
#define RATE 48000
#define MAX_SECONDS 60

static int qint(httpd_req_t *req, const char *key, int dflt)
{
    char q[96], v[16];
    if (httpd_req_get_url_query_str(req, q, sizeof(q)) != ESP_OK) return dflt;
    if (httpd_query_key_value(q, key, v, sizeof(v)) != ESP_OK) return dflt;
    return atoi(v);
}

static esp_err_t fail(httpd_req_t *req, const char *status, const char *msg)
{
    httpd_resp_set_status(req, status);
    httpd_resp_set_type(req, "text/plain");
    return httpd_resp_sendstr(req, msg);
}

static esp_err_t reamp_work(httpd_req_t *req)
{
    int out = qint(req, "out", 3), rec = qint(req, "rec", 1), tail = qint(req, "tail", 1000), secs = qint(req, "seconds", 15);
    if (out < 1 || out > 7 || !(out & 1) || rec < 1 || rec > 8 || tail < 0 || tail > 10000 || secs < 1 || secs > MAX_SECONDS)
        return fail(req, "400 Bad Request", "out must be 1, 3, 5 or 7; rec 1-8; tail 0-10000 ms; seconds 1-60\n");
    size_t len = req->content_len;
    if (len % 4 || len > (size_t)MAX_SECONDS * RATE * 4) return fail(req, "400 Bad Request", "body must be float32 samples, at most 60 s\n");
    size_t play_n = len / 4, rec_n = play_n ? play_n + (size_t)tail * RATE / 1000 : (size_t)secs * RATE;
    float *play = play_n ? heap_caps_malloc(len, MALLOC_CAP_SPIRAM) : NULL;
    float *recb = heap_caps_malloc(rec_n * 4, MALLOC_CAP_SPIRAM);
    if ((play_n && !play) || !recb) { free(play); free(recb); return fail(req, "507 Insufficient Storage", "out of memory\n"); }
    for (size_t off = 0, timeouts = 0; off < len;) {
        int r = httpd_req_recv(req, (char *)play + off, len - off > 16384 ? 16384 : len - off);
        if (r == HTTPD_SOCK_ERR_TIMEOUT && ++timeouts < 10) continue;
        if (r <= 0) { free(play); free(recb); return fail(req, "408 Request Timeout", "upload failed\n"); }
        timeouts = 0; off += r;
    }
    int err;
    ESP_LOGI(TAG, "playing %u samples into USB %d/%d, recording USB %d for %u samples", (unsigned)play_n, out, out + 1, rec, (unsigned)rec_n);
    size_t got = usb_link_reamp(play, play_n, out - 1, recb, rec_n, rec - 1, &err);
    free(play);
    if (err == 1 || err == 2) {
        free(recb);
        return fail(req, err == 1 ? "503 Service Unavailable" : "409 Conflict", err == 1 ? "no audio stream from the Helix\n" : "another reamp is running\n");
    }
    if (err == 3) ESP_LOGW(TAG, "stream stalled: %u of %u samples", (unsigned)got, (unsigned)rec_n);
    httpd_resp_set_type(req, "application/octet-stream");
    char n[16]; snprintf(n, sizeof(n), "%u", (unsigned)got);
    httpd_resp_set_hdr(req, "X-Samples", n);
    const char *p = (const char *)recb; size_t left = got * 4;
    esp_err_t e = ESP_OK;
    while (left && e == ESP_OK) { size_t k = left > 16384 ? 16384 : left; e = httpd_resp_send_chunk(req, p, k); p += k; left -= k; }
    if (e == ESP_OK) e = httpd_resp_send_chunk(req, NULL, 0);
    free(recb);
    return e;
}

// The work runs in its own task so the server stays free for the editor's WebSocket and other pages while
// audio plays (a reamp takes as long as the audio, plus the transfer).
static volatile bool s_busy;
static void reamp_task(void *arg)
{
    httpd_req_t *req = arg;
    reamp_work(req);
    httpd_req_async_handler_complete(req);
    s_busy = false;
    vTaskDelete(NULL);
}

static esp_err_t reamp_handler(httpd_req_t *req)
{
    if (s_busy) return fail(req, "409 Conflict", "another reamp is running\n");
    httpd_req_t *copy = NULL;
    if (httpd_req_async_handler_begin(req, &copy) != ESP_OK) return fail(req, "500 Internal Server Error", "no async slot\n");
    s_busy = true;
    if (xTaskCreate(reamp_task, "reamp", 6144, copy, 4, NULL) != pdPASS) {
        s_busy = false; httpd_req_async_handler_complete(copy);
        return ESP_FAIL;
    }
    return ESP_OK;
}

void reamp_register(httpd_handle_t server)
{
    httpd_uri_t u = { .uri = "/reamp", .method = HTTP_POST, .handler = reamp_handler };
    httpd_register_uri_handler(server, &u);
}
