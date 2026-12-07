// Tandem button firmware for the M5Stack Atom VoiceS3R.
//
// Hold the button to ask: the microphone streams to the bridge while held.
// Tap to replay the doctor's words, or to stop playback. Double-press to
// record a conversation; the next press ends it. Answers arrive from the
// bridge as PCM and play on the Atom's own speaker.
// Protocol: docs/device-protocol.md.
//
// The board has no status LED, so feedback is by tone: one low tone at
// power-on, a rising pair when the bridge connects, a tone on press and a
// lower one on release. Until the bridge connects, a short beep every few
// seconds means no Wi-Fi and two mean Wi-Fi but no bridge. A falling pair
// means the bridge connection was lost.
//
// The Pi and the Atom choose Wi-Fi separately, so where several saved networks
// are in range they can join different ones. The Atom settles it: on a network
// where the Pi doesn't answer for PI_ABSENT_MS, it moves to the next saved
// network in range, until it finds the one the Pi is on.

#include <M5Unified.h>
#include <WiFi.h>
#include <ESPmDNS.h>
#include <WebSocketsClient.h>
#include "config.h"  // copy include/config.example.h to include/config.h

static const uint32_t SAMPLE_RATE = 16000;  // s16le mono, both directions
static const size_t FRAME_SAMPLES = 1600;   // 100 ms
static const uint32_t HOLD_MS = 200;        // held this long, a press is a question
static const uint32_t DOUBLE_MS = 400;      // a second short press within this is a double-press
static const uint32_t MAX_HOLD_MS = 30000;  // the bridge caps questions at 30 s too
static const size_t RING_SAMPLES = SAMPLE_RATE * 4;
static const size_t PREBUFFER_SAMPLES = FRAME_SAMPLES * 3;
static const uint8_t VOLUME = 160;          // 255 was scratchy on this speaker
static const uint32_t SPEAKER_SETTLE_MS = 80;
static const uint8_t BEEP_CHANNEL = 1;      // answers use channel 0
static const float BEEP_LEVEL = 0.22f;     // of full scale
static const size_t BEEP_MAX_SAMPLES = SAMPLE_RATE / 5;
static const uint32_t SEARCH_SOUND_MS = 5000;  // how often the searching beeps repeat
static const uint32_t LOOKUP_MS = 10000;       // while disconnected, look the bridge up this often
// Long enough for three lookups. A Pi still booting on the same network costs
// nothing: with no other saved network in range the Atom stays put.
static const uint32_t PI_ABSENT_MS = 30000;
static const uint32_t JOIN_MS = 10000;  // give up joining a network after this

WebSocketsClient ws;
static bool connected = false;

struct Network {
  const char* ssid;
  const char* pass;
};
static const Network NETWORKS[] = {
    {WIFI_SSID, WIFI_PASS},
#ifdef WIFI_SSID_2
    {WIFI_SSID_2, WIFI_PASS_2},
#endif
#ifdef WIFI_SSID_3
    {WIFI_SSID_3, WIFI_PASS_3},
#endif
};
static const size_t NETWORK_COUNT = sizeof(NETWORKS) / sizeof(NETWORKS[0]);
static bool tried[NETWORK_COUNT];  // joined (or failed to) this round without finding the Pi
static int current = -1;           // index of the network joined last
// When the current network last showed the Pi: an mDNS answer or the bridge.
// Joining resets it, to give the Pi PI_ABSENT_MS to appear.
static uint32_t lastPiSignAt = 0;

// Finding the bridge. A .local name is looked up again while disconnected,
// because a hotspot that drops and comes back can give the Pi a new address.
static String bridgeName;  // the .local name without ".local"; empty for a fixed address
static IPAddress bridgeIp;
static bool wsStarted = false;
static bool wifiUp = false;
static bool mdnsStarted = false;
static uint32_t lastLookupAt = 0;
static uint32_t lastWifiTryAt = 0;
static uint32_t lastSearchSoundAt = 0;

// M5Unified's mic and speaker queue pointers to caller-owned blocks, two deep.
// Rotating through three blocks keeps a queued block from being overwritten.
static int16_t micBlocks[3][FRAME_SAMPLES];
static int micIdx = 0;
static int micQueued = 0;
static int16_t playBlocks[3][FRAME_SAMPLES];
static int playIdx = 0;
static int16_t beepBlock[BEEP_MAX_SAMPLES];

// Answer audio waiting to be played. The bridge paces what it sends, so this
// only has to absorb network jitter.
static int16_t* ring = nullptr;
static size_t ringRead = 0;
static size_t ringCount = 0;
static bool playing = false;
static bool endPending = false;      // bridge has sent everything; report when drained
static bool recordAfterPlayback = false;  // then start a recording session

static bool recording = false;  // the mic is streaming: a held question or a session
static bool session = false;    // ...and it's a recording session, ended by the next press
static uint32_t pressedAt = 0;
static bool pressHandled = true;
static bool tapPending = false;  // a short press waiting to see if a second follows
static uint32_t tapAt = 0;

// A sine with a soft start and a long fade. M5.Speaker.tone() starts and stops
// abruptly, which sounds harsh on this speaker.
static void beep(float freq, uint32_t ms) {
  size_t n = min((size_t)(SAMPLE_RATE * ms / 1000), BEEP_MAX_SAMPLES);
  const float attack = SAMPLE_RATE * 0.012f;
  const float release = n * 0.6f;
  for (size_t i = 0; i < n; i++) {
    float env = min(1.0f, i / attack) * min(1.0f, (n - i) / release);
    beepBlock[i] = (int16_t)(32767.0f * BEEP_LEVEL * env * sinf(2.0f * PI * freq * i / SAMPLE_RATE));
  }
  M5.Speaker.playRaw(beepBlock, n, SAMPLE_RATE, false, 1, BEEP_CHANNEL, true);
  while (M5.Speaker.isPlaying(BEEP_CHANNEL)) delay(1);
}

// ---- Playback ---------------------------------------------------------------

static void ringPush(const uint8_t* bytes, size_t length) {
  size_t n = length / sizeof(int16_t);
  if (n > RING_SAMPLES - ringCount) n = RING_SAMPLES - ringCount;  // drop overflow
  size_t write = (ringRead + ringCount) % RING_SAMPLES;
  size_t first = min(n, RING_SAMPLES - write);
  memcpy(ring + write, bytes, first * sizeof(int16_t));
  memcpy(ring, bytes + first * sizeof(int16_t), (n - first) * sizeof(int16_t));
  ringCount += n;
}

static void stopPlayback() {
  ringCount = 0;
  playing = false;
  endPending = false;
  recordAfterPlayback = false;
  M5.Speaker.stop(0);
}

static void startMic() {
  M5.Speaker.end();
  M5.Mic.begin();
  micIdx = 0;
  micQueued = 0;
  recording = true;
}

static void pumpPlayback() {
  if (recording) return;
  if (!playing) {
    if (ringCount >= PREBUFFER_SAMPLES || (endPending && ringCount > 0)) {
      playing = true;
    } else if (endPending && !M5.Speaker.isPlaying(0)) {
      endPending = false;
      ws.sendTXT("{\"type\":\"played\"}");
      if (recordAfterPlayback) {
        recordAfterPlayback = false;
        session = true;
        startMic();
      }
      return;
    } else {
      return;
    }
  }
  if (M5.Speaker.isPlaying(0) >= 2) return;  // one playing, one queued
  size_t n = min(ringCount, FRAME_SAMPLES);
  if (n == 0) {
    playing = false;
    return;
  }
  if (n < FRAME_SAMPLES && !endPending) return;  // wait for a full block
  int16_t* block = playBlocks[playIdx];
  playIdx = (playIdx + 1) % 3;
  size_t first = min(n, RING_SAMPLES - ringRead);
  memcpy(block, ring + ringRead, first * sizeof(int16_t));
  memcpy(block + first, ring, (n - first) * sizeof(int16_t));
  ringRead = (ringRead + n) % RING_SAMPLES;
  ringCount -= n;
  M5.Speaker.playRaw(block, n, SAMPLE_RATE, false, 1, 0);
}

// ---- Recording --------------------------------------------------------------
// The mic and speaker share one I2S port, so only one runs at a time.

static void startQuestion() {
  stopPlayback();
  beep(587, 90);
  ws.sendTXT("{\"type\":\"hold_start\"}");
  session = false;
  startMic();
}

static void sendMicBlock(int idx) {
  ws.sendBIN((uint8_t*)micBlocks[idx], FRAME_SAMPLES * sizeof(int16_t));
}

static void pumpRecording() {
  if (M5.Mic.record(micBlocks[micIdx], FRAME_SAMPLES, SAMPLE_RATE)) {
    micQueued++;
    // Queuing block N means block N-2 has been filled.
    if (micQueued >= 3) sendMicBlock((micIdx + 1) % 3);
    micIdx = (micIdx + 1) % 3;
  }
}

// Ends a question or a session: sends what the mic still holds, then `message`.
static void stopMic(const char* message) {
  while (M5.Mic.isRecording()) delay(1);
  int pending = micQueued < 2 ? micQueued : 2;
  for (int i = pending; i >= 1; i--) sendMicBlock((micIdx + 3 - i) % 3);
  M5.Mic.end();
  M5.Speaker.begin();
  M5.Speaker.setVolume(VOLUME);
  ws.sendTXT(message);
  recording = false;
  session = false;
  // A tone played straight after the speaker restarts is lost while the
  // amplifier comes up.
  delay(SPEAKER_SETTLE_MS);
  beep(440, 90);
}

// ---- WebSocket --------------------------------------------------------------

static void onWs(WStype_t type, uint8_t* payload, size_t length) {
  switch (type) {
    case WStype_CONNECTED: {
      connected = true;
      memset(tried, 0, sizeof(tried));
      String hello = String("{\"type\":\"hello\",\"device\":\"") + DEVICE_ID + "\",\"speaker\":true}";
      ws.sendTXT(hello);
      Serial.println("bridge connected");
      beep(523, 80);
      beep(784, 100);
      break;
    }
    case WStype_DISCONNECTED: {
      bool wasConnected = connected;
      connected = false;
      if (recording) {
        M5.Mic.end();
        M5.Speaker.begin();
        M5.Speaker.setVolume(VOLUME);
        recording = false;
        session = false;
        delay(SPEAKER_SETTLE_MS);
      }
      stopPlayback();
      if (wasConnected) {
        Serial.println("bridge disconnected");
        beep(784, 80);
        beep(523, 100);
        lastLookupAt = lastSearchSoundAt = lastPiSignAt = millis();
      }
      break;
    }
    case WStype_BIN:
      if (!recording) ringPush(payload, length);
      break;
    case WStype_TEXT: {
      // A few fixed messages; not worth a JSON library.
      String msg((char*)payload, length);
      if (msg.indexOf("\"audio_stop\"") >= 0) {
        stopPlayback();
      } else if (msg.indexOf("\"audio_end\"") >= 0) {
        endPending = true;
      } else if (msg.indexOf("\"record_start\"") >= 0) {
        // Start the mic once "Now recording" has finished playing.
        recordAfterPlayback = true;
        endPending = true;
      }
      break;
    }
    default:
      break;
  }
}

// ---- Setup and loop ---------------------------------------------------------

void setup() {
  auto cfg = M5.config();
  M5.begin(cfg);
  Serial.begin(115200);

  ring = (int16_t*)ps_malloc(RING_SAMPLES * sizeof(int16_t));
  if (!ring) ring = (int16_t*)malloc(RING_SAMPLES * sizeof(int16_t));

  M5.Mic.end();
  M5.Speaker.begin();
  M5.Speaker.setVolume(VOLUME);
  beep(392, 100);  // power-on

  WiFi.persistent(false);  // the network changes often; don't rewrite flash each time
  WiFi.mode(WIFI_STA);

  ws.onEvent(onWs);
  ws.setReconnectInterval(2000);
  ws.enableHeartbeat(15000, 3000, 2);

  // A .local name is looked up by mDNS once Wi-Fi is up (findBridge), since the
  // address a hotspot or router gives the bridge changes. WebSocketsClient's own
  // lookup only uses DNS.
  String host = BRIDGE_HOST;
  if (host.endsWith(".local")) {
    bridgeName = host.substring(0, host.length() - 6);
  } else {
    ws.begin(host, BRIDGE_PORT, "/atom");
    wsStarted = true;
  }
}

// Points the socket at the bridge's current address, if mDNS answers.
static void lookUpBridge() {
  lastLookupAt = millis();
  Serial.printf("looking for %s\n", BRIDGE_HOST);
  IPAddress ip = MDNS.queryHost(bridgeName, 1500);
  if (ip == IPAddress()) return;
  lastPiSignAt = millis();
  if (!wsStarted || ip != bridgeIp) {
    bridgeIp = ip;
    Serial.printf("bridge %s:%d\n", ip.toString().c_str(), BRIDGE_PORT);
    if (wsStarted) ws.disconnect();  // frees the socket begin() would drop
    ws.begin(ip.toString(), BRIDGE_PORT, "/atom");
    wsStarted = true;
  }
}

static void searchingSound(int beeps) {
  if (millis() - lastSearchSoundAt < SEARCH_SOUND_MS) return;
  for (int i = 0; i < beeps; i++) {
    if (i) delay(120);
    beep(330, 60);
  }
  lastSearchSoundAt = millis();
}

// The strongest saved network in the last scan that hasn't been tried this
// round, or -1. Fills in the channel and BSSID to join it by.
static int pickNetwork(int found, int32_t& channel, uint8_t* bssid) {
  int best = -1;
  int32_t bestRssi = INT32_MIN;
  for (int i = 0; i < found; i++) {
    String ssid = WiFi.SSID(i);
    for (size_t k = 0; k < NETWORK_COUNT; k++) {
      if (tried[k] || ssid != NETWORKS[k].ssid || WiFi.RSSI(i) <= bestRssi) continue;
      best = k;
      bestRssi = WiFi.RSSI(i);
      channel = WiFi.channel(i);
      memcpy(bssid, WiFi.BSSID(i), 6);
    }
  }
  return best;
}

// Joins the strongest saved network in range not yet tried this round,
// starting a new round once all have been. Blocks for the scan and the join.
static void joinWifi() {
  int found = WiFi.scanNetworks();
  int32_t channel = 0;
  uint8_t bssid[6];
  int k = pickNetwork(found, channel, bssid);
  if (k < 0) {
    memset(tried, 0, sizeof(tried));
    k = pickNetwork(found, channel, bssid);
  }
  WiFi.scanDelete();
  if (k < 0) return;  // none in range
  current = k;
  Serial.printf("joining %s\n", NETWORKS[k].ssid);
  WiFi.begin(NETWORKS[k].ssid, NETWORKS[k].pass, channel, bssid);
  uint32_t start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < JOIN_MS) delay(100);
  if (WiFi.status() != WL_CONNECTED) {
    Serial.printf("couldn't join %s\n", NETWORKS[k].ssid);
    tried[k] = true;
    WiFi.disconnect();
  }
}

// After PI_ABSENT_MS on this network with no sign of the Pi, leaves it if
// another saved network is in range. The next joinWifi() picks that one, since
// this one is now marked tried.
static void moveIfPiAbsent() {
  if (NETWORK_COUNT < 2 || millis() - lastPiSignAt < PI_ABSENT_MS) return;
  lastPiSignAt = millis();
  if (current >= 0) tried[current] = true;
  int found = WiFi.scanNetworks();
  int32_t channel = 0;
  uint8_t bssid[6];
  int k = pickNetwork(found, channel, bssid);
  WiFi.scanDelete();
  if (k < 0) {
    // Nothing else in range, so the Pi can only turn up here.
    Serial.printf("no Pi on %s yet; no other saved network in range\n", WiFi.SSID().c_str());
    memset(tried, 0, sizeof(tried));
    return;
  }
  Serial.printf("no Pi on %s; moving to %s\n", WiFi.SSID().c_str(), NETWORKS[k].ssid);
  WiFi.disconnect();
}

// Runs while the bridge isn't connected: keeps joining Wi-Fi, looks the bridge
// up again now and then, moves networks if the Pi isn't on this one, and beeps
// which of Wi-Fi and bridge is missing.
static void findBridge() {
  if (WiFi.status() != WL_CONNECTED) {
    if (wifiUp) Serial.println("Wi-Fi lost");
    wifiUp = false;
    if (millis() - lastWifiTryAt >= 1000) {
      joinWifi();
      lastWifiTryAt = millis();
    }
    if (WiFi.status() != WL_CONNECTED) {
      searchingSound(1);
      return;
    }
  }
  if (!wifiUp) {
    wifiUp = true;
    lastPiSignAt = millis();
    Serial.printf("Wi-Fi up on %s, %s\n", WiFi.SSID().c_str(), WiFi.localIP().toString().c_str());
    if (!mdnsStarted) mdnsStarted = MDNS.begin(DEVICE_ID);
    if (!bridgeName.isEmpty()) lookUpBridge();
  } else if (!bridgeName.isEmpty() && millis() - lastLookupAt >= LOOKUP_MS) {
    lookUpBridge();
  }
  moveIfPiAbsent();
  searchingSound(2);
}

void loop() {
  M5.update();
  ws.loop();
  if (!connected) {
    findBridge();
    return;
  }

  pumpPlayback();

  if (M5.BtnA.wasPressed()) {
    if (session) {
      stopMic("{\"type\":\"record_end\"}");
      pressHandled = true;  // this press only ends the session
    } else {
      pressedAt = millis();
      pressHandled = false;
    }
  }

  if (M5.BtnA.isPressed() && !pressHandled && millis() - pressedAt >= HOLD_MS) {
    pressHandled = true;
    tapPending = false;
    startQuestion();
  }

  if (recording) {
    pumpRecording();
    if (!connected) return;  // the socket dropped mid-recording
    if (!session && millis() - pressedAt > MAX_HOLD_MS) stopMic("{\"type\":\"hold_end\"}");
  }

  if (M5.BtnA.wasReleased()) {
    if (recording && !session) {
      stopMic("{\"type\":\"hold_end\"}");
    } else if (!pressHandled) {
      if (tapPending) {
        tapPending = false;
        ws.sendTXT("{\"type\":\"double\"}");
      } else {
        tapPending = true;
        tapAt = millis();
      }
    }
    pressHandled = true;
  }

  // A short press is a tap only once no second press has followed it.
  if (tapPending && !M5.BtnA.isPressed() && millis() - tapAt >= DOUBLE_MS) {
    tapPending = false;
    ws.sendTXT("{\"type\":\"tap\"}");
  }
}
