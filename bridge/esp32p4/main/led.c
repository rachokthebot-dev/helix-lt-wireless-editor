// Status LED: an optional WS2812 (the housing holds a 5 mm WS2812D-F5 under the top).
// The ESP32-P4-NANO has no addressable LED of its own: set LED_GPIO to the pin it
// is wired to, or leave it at -1 and the bridge runs without one. Kept dim.
//
//   blue, blinking          joining the home network
//   amber, steady           network up, no Helix on USB
//   green, breathing        Helix ready, home network, no editor connected
//   cyan, breathing         Helix ready, bridge's own network, no editor connected
//   green / cyan, steady    an editor is connected; flickers white on traffic
//   red, fast blink         something failed (shown for 3 s, then back to the above)
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_timer.h"
#include "esp_log.h"
#include "led_strip.h"
#include "bridge.h"

#define LED_GPIO -1  // not wired yet
#define LEVEL 28   // of 255: bright enough to read in daylight, not a stage light

static led_strip_handle_t s_strip;
static volatile int s_net = NET_JOINING;
static volatile bool s_helix, s_client;
static volatile int64_t s_activity_until, s_error_until;

void led_net(int state) { s_net = state; }
void led_helix(bool present) { s_helix = present; }
void led_client(bool connected) { s_client = connected; }
void led_activity(void) { s_activity_until = esp_timer_get_time() + 40000; }
void led_error(void) { s_error_until = esp_timer_get_time() + 3000000; }

static void set(int r, int g, int b) { led_strip_set_pixel(s_strip, 0, r, g, b); led_strip_refresh(s_strip); }

static void led_task(void *arg)
{
    while (1) {
        int64_t now = esp_timer_get_time();
        int ms = (int)(now / 1000);
        int blink = (ms / 500) % 2, fast = (ms / 120) % 2;
        int tri = ms % 2000; tri = tri < 1000 ? tri : 2000 - tri;   // 0..1000..0 over 2 s
        int breath = 6 + (LEVEL - 6) * tri / 1000;
        bool ap = s_net == NET_OWN_AP;
        if (now < s_error_until) set(fast ? LEVEL : 0, 0, 0);
        else if (s_net == NET_JOINING) set(0, 0, blink ? LEVEL : 0);
        else if (!s_helix) set(LEVEL, LEVEL / 3, 0);
        else if (s_client && now < s_activity_until) set(LEVEL, LEVEL, LEVEL);
        else if (s_client) set(0, LEVEL, ap ? LEVEL : 0);
        else set(0, breath, ap ? breath : 0);
        vTaskDelay(pdMS_TO_TICKS(20));
    }
}

void led_start(void)
{
    if (LED_GPIO < 0) return;
    led_strip_config_t cfg = { .strip_gpio_num = LED_GPIO, .max_leds = 1 };
    led_strip_rmt_config_t rmt = { .resolution_hz = 10 * 1000 * 1000 };
    if (led_strip_new_rmt_device(&cfg, &rmt, &s_strip) != ESP_OK) { ESP_LOGE("led", "no status LED"); return; }
    set(0, 0, 0);
    xTaskCreate(led_task, "led", 2048, NULL, 2, NULL);
}
