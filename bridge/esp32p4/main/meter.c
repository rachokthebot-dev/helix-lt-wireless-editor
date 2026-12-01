// Loudness of the Helix's USB 1/2 output (ITU-R BS.1770 / EBU R128 measures).
// Fed with interleaved 32-bit frames from the USB audio stream; every 100 ms it publishes
// the block's loudness, momentary (400 ms), short-term (3 s) and the sample peak.
// Windowed averages longer than 3 s, gating against silence and the history are the
// browser's job; this file only does the per-sample work.
#include <math.h>
#include <stdio.h>
#include <string.h>
#include "esp_log.h"
#include "esp_timer.h"
#include "bridge.h"

static const char *TAG = "meter";

typedef struct { float b0, b1, b2, a1, a2; } biquad_t;
typedef struct { float z1, z2; } bq_state_t;   // transposed direct form II

static biquad_t s_shelf, s_hpf;                 // K-weighting: high shelf, then high pass
static bq_state_t s_st[2][2];                   // [channel][stage]
static unsigned s_rate, s_block_frames, s_frames;
static double s_sum[2];                         // K-weighted sum of squares this block
static float s_peak;                            // largest |sample| this block, either channel
#define BLOCKS 30                               // 3 s of 100 ms blocks
static double s_ms[BLOCKS];                     // mean square per block (L + R)
static unsigned s_nblocks, s_head;

static inline float run(const biquad_t *f, bq_state_t *s, float x)
{
    float y = f->b0 * x + s->z1;
    s->z1 = f->b1 * x - f->a1 * y + s->z2;
    s->z2 = f->b2 * x - f->a2 * y;
    return y;
}

// The BS.1770 pre-filter and RLB high pass for any sample rate (the published 48 kHz
// coefficients fall out of these formulas).
void meter_set_rate(unsigned rate)
{
    double fs = rate;
    double K = tan(M_PI * 1681.974450955533 / fs), Q = 0.7071752369554196;
    double Vh = pow(10.0, 3.999843853973347 / 20.0), Vb = pow(Vh, 0.4996667741545416);
    double a0 = 1.0 + K / Q + K * K;
    s_shelf = (biquad_t){ (Vh + Vb * K / Q + K * K) / a0, 2.0 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0,
                          2.0 * (K * K - 1.0) / a0, (1.0 - K / Q + K * K) / a0 };
    K = tan(M_PI * 38.13547087602444 / fs); Q = 0.5003270373238773;
    a0 = 1.0 + K / Q + K * K;
    s_hpf = (biquad_t){ 1.0, -2.0, 1.0, 2.0 * (K * K - 1.0) / a0, (1.0 - K / Q + K * K) / a0 };
    s_rate = rate; s_block_frames = rate / 10;
    memset(s_st, 0, sizeof(s_st)); memset(s_sum, 0, sizeof(s_sum)); memset(s_ms, 0, sizeof(s_ms));
    s_frames = 0; s_peak = 0; s_nblocks = 0; s_head = 0;
    ESP_LOGI(TAG, "loudness meter at %u Hz", rate);
}

static double lufs(double ms) { return ms > 1e-12 ? -0.691 + 10.0 * log10(ms) : -99.0; }

static void block_done(void)
{
    double ms = (s_sum[0] + s_sum[1]) / s_block_frames;
    s_ms[s_head] = ms; s_head = (s_head + 1) % BLOCKS;
    if (s_nblocks < BLOCKS) s_nblocks++;
    double m = 0, st = 0;
    unsigned nm = s_nblocks < 4 ? s_nblocks : 4;
    for (unsigned i = 0; i < s_nblocks; i++) {
        double v = s_ms[(s_head + BLOCKS - 1 - i) % BLOCKS];
        st += v;
        if (i < nm) m += v;
    }
    char json[128];
    int n = snprintf(json, sizeof(json), "{\"t\":%lld,\"b\":%.2f,\"m\":%.2f,\"s\":%.2f,\"p\":%.2f}",
                     (long long)(esp_timer_get_time() / 1000), lufs(ms), lufs(m / nm), lufs(st / s_nblocks),
                     s_peak > 1e-9f ? 20.0 * log10(s_peak) : -99.0);
    web_meter_send(json, n);
    s_sum[0] = s_sum[1] = 0; s_peak = 0; s_frames = 0;
}

// frames: interleaved little-endian 32-bit slots, 24-bit samples left-justified; channels 0 and 1 are USB 1/2.
void meter_feed(const uint8_t *data, size_t bytes, unsigned channels)
{
    if (!s_rate) return;
    size_t stride = 4u * channels, n = bytes / stride;
    for (size_t f = 0; f < n; f++) {
        const uint8_t *p = data + f * stride;
        for (int c = 0; c < 2; c++) {
            int32_t v = (int32_t)((uint32_t)p[4 * c] | (uint32_t)p[4 * c + 1] << 8 | (uint32_t)p[4 * c + 2] << 16 | (uint32_t)p[4 * c + 3] << 24);
            float x = (float)v * (1.0f / 2147483648.0f);
            float a = fabsf(x);
            if (a > s_peak) s_peak = a;
            float y = run(&s_hpf, &s_st[c][1], run(&s_shelf, &s_st[c][0], x));
            s_sum[c] += (double)(y * y);
        }
        if (++s_frames >= s_block_frames) block_done();
    }
}
