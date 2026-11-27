// Wi-Fi: join the home network; if no address within 15 s, run our own AP.
#include <string.h>
#include <stdio.h>
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "esp_wifi.h"
#include "esp_event.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "mdns.h"
#include "secrets.h"
#include "bridge.h"

static const char *TAG = "wifi";
static EventGroupHandle_t s_ev;
#define GOT_IP BIT0
static bool s_ap_mode = false;
static esp_netif_t *s_sta, *s_ap;
static char s_ip[16] = "";
static int s_state = 0; // 0 joining, 1 home, 2 own network

const char *wifi_state(void) { return s_state == 1 ? "home" : s_state == 2 ? "own" : "joining"; }
const char *wifi_ip(void) { return s_ip; }

static void on_event(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    if (base == WIFI_EVENT && id == WIFI_EVENT_STA_START) {
        esp_wifi_connect();
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_CONNECTED) {
        // A link-local IPv6 address lets helixbridge.local answer AAAA lookups;
        // without one, clients that ask for IPv6 first wait seconds before falling back.
        esp_netif_create_ip6_linklocal(s_sta);
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
        if (!s_ap_mode) s_state = 0;
        xEventGroupClearBits(s_ev, GOT_IP);
        if (!s_ap_mode) led_net(NET_JOINING);
        if (!s_ap_mode) esp_wifi_connect();
    } else if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        ip_event_got_ip_t *e = data;
        ESP_LOGI(TAG, "joined %s, address " IPSTR ":%d", HOME_WIFI_SSID, IP2STR(&e->ip_info.ip), BRIDGE_PORT);
        xEventGroupSetBits(s_ev, GOT_IP);
        led_net(NET_HOME);
        s_state = 1;
        snprintf(s_ip, sizeof(s_ip), IPSTR, IP2STR(&e->ip_info.ip));
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_AP_STACONNECTED) {
        ESP_LOGI(TAG, "a device joined %s", BRIDGE_AP_SSID);
    }
}

static void start_mdns(void)
{
    ESP_ERROR_CHECK(mdns_init());
    mdns_hostname_set("helixbridge");
    mdns_instance_name_set("Helix bridge");
    mdns_service_add(NULL, "_hxbridge", "_tcp", BRIDGE_PORT, NULL, 0);
}

void wifi_start(void)
{
    s_ev = xEventGroupCreate();
    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    s_sta = esp_netif_create_default_wifi_sta();
    s_ap = esp_netif_create_default_wifi_ap();

    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&cfg));
    ESP_ERROR_CHECK(esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, on_event, NULL));
    ESP_ERROR_CHECK(esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, on_event, NULL));
    ESP_ERROR_CHECK(esp_wifi_set_storage(WIFI_STORAGE_RAM));

    wifi_config_t sta = {0};
    strlcpy((char *)sta.sta.ssid, HOME_WIFI_SSID, sizeof(sta.sta.ssid));
    strlcpy((char *)sta.sta.password, HOME_WIFI_PASSWORD, sizeof(sta.sta.password));
    ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_STA));
    ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_STA, &sta));
    ESP_ERROR_CHECK(esp_wifi_start());
    ESP_LOGI(TAG, "joining %s", HOME_WIFI_SSID);

    EventBits_t bits = xEventGroupWaitBits(s_ev, GOT_IP, pdFALSE, pdTRUE, pdMS_TO_TICKS(15000));
    if (!(bits & GOT_IP)) {
        ESP_LOGW(TAG, "%s not reachable; starting own network %s", HOME_WIFI_SSID, BRIDGE_AP_SSID);
        s_ap_mode = true;
        esp_wifi_disconnect();
        ESP_ERROR_CHECK(esp_wifi_stop());
        wifi_config_t ap = {0};
        strlcpy((char *)ap.ap.ssid, BRIDGE_AP_SSID, sizeof(ap.ap.ssid));
        strlcpy((char *)ap.ap.password, BRIDGE_AP_PASSWORD, sizeof(ap.ap.password));
        ap.ap.ssid_len = strlen(BRIDGE_AP_SSID);
        ap.ap.channel = 6;
        ap.ap.max_connection = 2;
        ap.ap.authmode = WIFI_AUTH_WPA2_PSK;
        ESP_ERROR_CHECK(esp_wifi_set_mode(WIFI_MODE_AP));
        ESP_ERROR_CHECK(esp_wifi_set_config(WIFI_IF_AP, &ap));
        ESP_ERROR_CHECK(esp_wifi_start());
        led_net(NET_OWN_AP);
        s_state = 2;
        strlcpy(s_ip, "192.168.4.1", sizeof(s_ip));
        esp_netif_create_ip6_linklocal(s_ap);
        ESP_LOGI(TAG, "own network %s up, address 192.168.4.1:%d", BRIDGE_AP_SSID, BRIDGE_PORT);
    }
    esp_wifi_set_ps(WIFI_PS_NONE); // latency over power: knob drags are many small transfers
    start_mdns();
}
