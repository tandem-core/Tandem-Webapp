// Copy to config.h (kept out of git) and fill in.
#pragma once

// The Atom only joins 2.4 GHz networks.
#define WIFI_SSID "your-network"
#define WIFI_PASS "your-password"

// Optional second network, such as a phone hotspot. The Atom joins whichever
// is in range.
// #define WIFI_SSID_2 "your-hotspot"
// #define WIFI_PASS_2 "your-password"

// The computer running the bridge: an address, or a .local name.
#define BRIDGE_HOST "tandem-pi.local"
#define BRIDGE_PORT 8765

// Shown in the bridge log; a speaker tab at /device?atom=<id> pairs with it.
#define DEVICE_ID "atom-voice-1"
