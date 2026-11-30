// Tandem button firmware for the M5Stack Atom Echo.
//
// Hold the button to ask (the microphone streams to the bridge while held);
// tap to replay the doctor's words or stop playback. The status LED follows
// the bridge's "led" messages. Protocol: docs/device-protocol.md.
//
// NOT YET COMPILED OR RUN. Written against the M5Unified, arduinoWebSockets and
// Adafruit_NeoPixel APIs; expect small fixes on first build. See README.md.
//
// Libraries (Arduino Library Manager):
//   M5Unified (M5Stack), WebSockets (Markus Sattler), Adafruit NeoPixel
// Board: M5Stack ATOM (M5Stack board package) or ESP32 Pico Kit.

#include <M5Unified.h>
#include <WiFi.h>
#include <WebSocketsClient.h>
#include <Adafruit_NeoPixel.h>
#include "config.h"  // copy config.example.h to config.h and fill in

// ---- Settings ---------------------------------------------------------------

static const uint32_t SAMPLE_RATE = 16000;   // bridge expects s16le, 16 kHz, mono
static const size_t FRAME_SAMPLES = 1600;    // 100 ms per WebSocket frame
static const uint32_t HOLD_MS = 350;         // longer than this is a hold, shorter a tap
static const uint32_t MAX_HOLD_MS = 30000;   // bridge also caps at 30 s
static const int LED_PIN = 27;               // SK6812 on the Atom Echo

// ---- State ------------------------------------------------------------------

WebSocketsClient ws;
Adafruit_NeoPixel led(1, LED_PIN, NEO_GRB + NEO_KHZ800);

// The mic queues up to two blocks; when record() returns for block N, block
// N-2 is complete. Three buffers let us send completed blocks while recording.
static int16_t frames[3][FRAME_SAMPLES];
static int frameIdx = 0;
static int framesQueued = 0;

static bool connected = false;
static bool recording = false;
static uint32_t pressedAt = 0;
static bool pressHandled = false;
static String ledState = "problem";
static uint32_t lastPulse = 0;

// ---- LED --------------------------------------------------------------------

void showLed(const String& state) {
  ledState = state;
  uint32_t c;
  if (state == "ready") c = led.Color(20, 20, 20);
  else if (state == "listening") c = led.Color(180, 0, 0);
  else if (state == "thinking") c = led.Color(180, 90, 0);
  else if (state == "speaking") c = led.Color(0, 60, 180);
  else if (state == "yes_no") c = led.Color(0, 140, 40);
  else c = led.Color(120, 80, 0);  // problem
  led.setPixelColor(0, c);
  led.show();
}

// Pulse thinking and yes_no so they read as "waiting".
void pulseLed() {
  if (ledState != "thinking" && ledState != "yes_no") return;
  if (millis() - lastPulse < 40) return;
  lastPulse = millis();
  float level = 0.35f + 0.65f * (0.5f + 0.5f * sinf(millis() / 250.0f));
  uint8_t r = ledState == "thinking" ? 180 * level : 0;
  uint8_t g = ledState == "thinking" ? 90 * level : 140 * level;
  uint8_t b = 0;
  led.setPixelColor(0, led.Color(r, g, b));
  led.show();
}

// ---- Audio: speaker for beeps, microphone for questions ----------------------
// The Atom Echo's mic and speaker share one I2S port; only one runs at a time.

void beep(float freq, uint32_t ms) {
  M5.Mic.end();
  M5.Speaker.begin();
  M5.Speaker.setVolume(120);
  M5.Speaker.tone(freq, ms);
  while (M5.Speaker.isPlaying()) delay(1);
  M5.Speaker.end();
}

void startRecording() {
  beep(880, 80);
  M5.Mic.begin();
  frameIdx = 0;
  framesQueued = 0;
  ws.sendTXT("{\"type\":\"hold_start\"}");
  showLed("listening");
  recording = true;
}

void sendFrame(int idx) {
  ws.sendBIN((uint8_t*)frames[idx], FRAME_SAMPLES * sizeof(int16_t));
}

// Called every loop while held: queue the next block, send the one that's done.
void pumpRecording() {
  if (M5.Mic.record(frames[frameIdx], FRAME_SAMPLES, SAMPLE_RATE)) {
    framesQueued++;
    if (framesQueued >= 3) sendFrame((frameIdx + 1) % 3);  // block N-2
    frameIdx = (frameIdx + 1) % 3;
  }
}

void stopRecording() {
  while (M5.Mic.isRecording()) delay(1);
  // Send the (up to) two blocks still in flight, oldest first.
  int pending = framesQueued < 2 ? framesQueued : 2;
  for (int i = pending; i >= 1; i--) sendFrame((frameIdx + 3 - i) % 3);
  M5.Mic.end();
  ws.sendTXT("{\"type\":\"hold_end\"}");
  recording = false;
  showLed("thinking");
  beep(660, 80);
}

// ---- WebSocket ----------------------------------------------------------------

void onWs(WStype_t type, uint8_t* payload, size_t length) {
  switch (type) {
    case WStype_CONNECTED: {
      connected = true;
      String hello = String("{\"type\":\"hello\",\"device\":\"") + DEVICE_ID + "\"}";
      ws.sendTXT(hello);
      break;
    }
    case WStype_DISCONNECTED:
      connected = false;
      showLed("problem");
      break;
    case WStype_TEXT: {
      // Only {"type":"led","state":"..."} is expected; avoid a JSON library.
      String msg((char*)payload, length);
      int at = msg.indexOf("\"state\":\"");
      if (msg.indexOf("\"led\"") >= 0 && at >= 0) {
        int start = at + 9;
        int end = msg.indexOf('"', start);
        if (end > start && !recording) showLed(msg.substring(start, end));
      }
      break;
    }
    default:
      break;
  }
}

// ---- Setup and loop -------------------------------------------------------------

void setup() {
  auto cfg = M5.config();
  M5.begin(cfg);
  led.begin();
  showLed("problem");

  M5.Speaker.end();  // mic and speaker can't run together; start with neither

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  while (WiFi.status() != WL_CONNECTED) {
    delay(250);
    pulseLed();
  }

  ws.begin(BRIDGE_HOST, BRIDGE_PORT, "/atom");
  ws.onEvent(onWs);
  ws.setReconnectInterval(2000);
  ws.enableHeartbeat(15000, 3000, 2);
}

void loop() {
  M5.update();
  ws.loop();
  pulseLed();

  if (!connected) return;

  if (M5.BtnA.wasPressed()) {
    pressedAt = millis();
    pressHandled = false;
  }

  if (M5.BtnA.isPressed() && !pressHandled && millis() - pressedAt >= HOLD_MS) {
    pressHandled = true;
    startRecording();
  }

  if (recording) {
    pumpRecording();
    if (millis() - pressedAt > MAX_HOLD_MS) stopRecording();
  }

  if (M5.BtnA.wasReleased()) {
    if (recording) {
      stopRecording();
    } else if (!pressHandled) {
      ws.sendTXT("{\"type\":\"tap\"}");
    }
    pressHandled = true;
  }
}
