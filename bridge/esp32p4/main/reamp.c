// POST /reamp: play audio into the Helix over USB while recording what comes back, for tone matching.
//
//   body:   mono 48 kHz float32 little-endian samples (may be empty: record only, e.g. the DI)
//   query:  out=N     USB playback pair to play into, 1-based first channel: 1 = USB 1/2, 3 = USB 3/4 (default 3)
//           rec=N     capture channel to record, 1-based: 1 = USB 1 (the Helix's output), 7 = the DI (default 1)
//           tail=MS   keep recording this long after the body ends (default 1000; reverb and delay tails)
//           seconds=S record length when the body is empty (default 15)
//           fmt=16    body and reply are int16 instead of float32: half the transfer
//           keep=1    remember the body, so later requests can play it again
//           reuse=1   play the remembered body (send none); 410 if there isn't one, for example after a restart
//   reply:  mono 48 kHz float32 (or int16) little-endian, the recorded channel. 409 if busy, 503 without Helix audio.
//   /status.json says "reamp":2 when fmt, keep and reuse are supported.
#include <math.h>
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

static float *s_kept; static size_t s_kept_n;   // the clip from keep=1; only touched while s_busy is held

static esp_err_t reamp_work(httpd_req_t *req)
{
    int out = qint(req, "out", 3), rec = qint(req, "rec", 1), tail = qint(req, "tail", 1000), secs = qint(req, "seconds", 15);
    bool pcm16 = qint(req, "fmt", 32) == 16, keep = qint(req, "keep", 0), reuse = qint(req, "reuse", 0);
    if (out < 1 || out > 7 || !(out & 1) || rec < 1 || rec > 8 || tail < 0 || tail > 10000 || secs < 1 || secs > MAX_SECONDS)
        return fail(req, "400 Bad Request", "out must be 1, 3, 5 or 7; rec 1-8; tail 0-10000 ms; seconds 1-60\n");
    size_t len = req->content_len, width = pcm16 ? 2 : 4;
    if (len % width || len > (size_t)MAX_SECONDS * RATE * width || (reuse && len)) return fail(req, "400 Bad Request", "body must be whole samples, at most 60 s, and empty with reuse\n");
    if (reuse && !s_kept) return fail(req, "410 Gone", "no clip kept: send it again\n");
    size_t play_n = reuse ? s_kept_n : len / width, rec_n = play_n ? play_n + (size_t)tail * RATE / 1000 : (size_t)secs * RATE;
    if (keep && !reuse) { free(s_kept); s_kept = NULL; s_kept_n = 0; }   // make room first
    float *play = reuse ? s_kept : play_n ? heap_caps_malloc(play_n * 4, MALLOC_CAP_SPIRAM) : NULL;
    float *recb = heap_caps_malloc(rec_n * 4, MALLOC_CAP_SPIRAM);
    #define DROP_PLAY() do { if (play != s_kept) free(play); } while (0)
    if ((play_n && !play) || !recb) { DROP_PLAY(); free(recb); return fail(req, "507 Insufficient Storage", "out of memory\n"); }
    // int16 arrives in the back half of the buffer and is widened from the front: sample i is read before it is overwritten
    char *in = (char *)play + (play_n * 4 - len);
    for (size_t off = 0, timeouts = 0; off < len;) {
        int r = httpd_req_recv(req, in + off, len - off > 16384 ? 16384 : len - off);
        if (r == HTTPD_SOCK_ERR_TIMEOUT && ++timeouts < 10) continue;
        if (r <= 0) { DROP_PLAY(); free(recb); return fail(req, "408 Request Timeout", "upload failed\n"); }
        timeouts = 0; off += r;
    }
    if (pcm16 && !reuse) for (size_t i = 0; i < play_n; i++) { int16_t v; memcpy(&v, in + i * 2, 2); play[i] = (float)v * (1.0f / 32768.0f); }
    if (keep && !reuse && play) { s_kept = play; s_kept_n = play_n; }
    int err;
    ESP_LOGI(TAG, "playing %u samples into USB %d/%d, recording USB %d for %u samples", (unsigned)play_n, out, out + 1, rec, (unsigned)rec_n);
    size_t got = usb_link_reamp(play, play_n, out - 1, recb, rec_n, rec - 1, &err);
    DROP_PLAY();
    if (err == 1 || err == 2) {
        free(recb);
        return fail(req, err == 1 ? "503 Service Unavailable" : "409 Conflict", err == 1 ? "no audio stream from the Helix\n" : "another reamp is running\n");
    }
    if (err == 3) ESP_LOGW(TAG, "stream stalled: %u of %u samples", (unsigned)got, (unsigned)rec_n);
    httpd_resp_set_type(req, "application/octet-stream");
    char n[16]; snprintf(n, sizeof(n), "%u", (unsigned)got);
    httpd_resp_set_hdr(req, "X-Samples", n);
    if (pcm16) for (size_t i = 0; i < got; i++) {   // narrowed in place, front to back
        float x = recb[i] * 32768.0f;
        int16_t v = x >= 32767.0f ? 32767 : x <= -32768.0f ? -32768 : (int16_t)lrintf(x);
        memcpy((char *)recb + i * 2, &v, 2);
    }
    const char *p = (const char *)recb; size_t left = got * width;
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
