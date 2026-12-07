// Copy to config.h (kept out of git) and fill in.
#pragma once

#define WIFI_SSID "your-network"
#define WIFI_PASS "your-password"

// The computer running `npm run atom-bridge`. A fixed IP is most reliable;
// "tandem-laptop.local" works on networks that pass mDNS.
#define BRIDGE_HOST "192.168.1.201"
#define BRIDGE_PORT 8765

// Pair this with the speaker tab: /device?atom=atom-echo-1
#define DEVICE_ID "atom-echo-1"
