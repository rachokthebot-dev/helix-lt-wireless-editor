// Copy to secrets.h (gitignored) and fill in.
#pragma once

// Home network: the bridge joins this when it is in range.
#define HOME_WIFI_SSID      "your-network-name"
#define HOME_WIFI_PASSWORD  "your-network-password"

// Bridge's own network, used away from home. The iPad joins this one.
// Password must be 8-63 characters.
#define BRIDGE_AP_SSID      "HelixBridge"
#define BRIDGE_AP_PASSWORD  "choose-8-plus-chars"

// Over-the-air updates (POST /ota, /ota-www; ota.sh reads it from here). Leave it out to turn them off.
#define OTA_PASSWORD        "choose-a-long-random-string"
