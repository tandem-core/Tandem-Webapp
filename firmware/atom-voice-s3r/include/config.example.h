// Copy to config.h (kept out of git) and fill in.
#pragma once

// The Atom only joins 2.4 GHz networks.
#define WIFI_SSID "your-network"
#define WIFI_PASS "your-password"

// Optional second and third networks, such as phone hotspots. The Atom starts
// on the strongest one in range and moves on if the Pi isn't there. Save the
// same networks on the Pi.
// #define WIFI_SSID_2 "your-hotspot"
// #define WIFI_PASS_2 "your-password"
// #define WIFI_SSID_3 "another-hotspot"
// #define WIFI_PASS_3 "its-password"

// The computer running the bridge: an address, or a .local name.
#define BRIDGE_HOST "tandem-pi.local"
#define BRIDGE_PORT 8765

// Shown in the bridge log; a speaker tab at /device?atom=<id> pairs with it.
#define DEVICE_ID "atom-voice-1"
