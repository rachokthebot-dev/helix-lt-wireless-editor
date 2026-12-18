idf_component_register(SRCS "main.c" "wifi.c" "usb_link.c" "web.c" "led.c" "meter.c" "ota.c" "reamp.c"
                       INCLUDE_DIRS "."
                       PRIV_REQUIRES usb esp_wifi esp_netif nvs_flash esp_event lwip esp_http_server spiffs esp_timer esp_app_format app_update esp_partition mbedtls)
# The web editor, built by ../../web/build.sh into web/dist, goes into the www partition.
spiffs_create_partition_image(www ${CMAKE_CURRENT_SOURCE_DIR}/../../../web/dist FLASH_IN_PROJECT)
