# Atom Echo firmware

Turns the M5Stack Atom Echo into Tandem's button:
- **Hold** streams the microphone to the bridge.
- **Tap** sends a tap.
- **Beeps** play on press and release.
- **The LED** follows the bridge's messages.

The full protocol is in [docs/device-protocol.md](../../docs/device-protocol.md).

**Status: written but never compiled or run.** It was written against the M5Unified, arduinoWebSockets and Adafruit NeoPixel APIs, and the hardware hasn't been available. Expect small compile fixes on the first build.

## Build and flash (Arduino IDE)

1. Install the board package:
   - Add `https://static-cdn.m5stack.com/resource/arduino/package_m5stack_index.json` under **Preferences → Additional boards manager URLs**.
   - Install **M5Stack** in the Boards Manager.
   - Select the board **M5Atom** (or **ESP32 PICO-D4**).
2. Install these libraries from the Library Manager:
   - **M5Unified** (by M5Stack)
   - **WebSockets** (by Markus Sattler)
   - **Adafruit NeoPixel**
3. Copy `config.example.h` to `config.h`. Fill in the Wi-Fi network, the laptop's IP address and a device ID.
4. Plug in the Atom over USB-C and upload.

## Test

1. On the laptop, start the backend and the bridge:

   ```bash
   npm run dev
   ```

   ```bash
   npm run atom-bridge
   ```

2. Open `http://localhost:3000/device?atom=atom-echo-1` and click **Enable sound**.
3. The bridge log should show `[atom-echo-1] Atom connected`. The LED should turn dim white (ready).
4. Hold the button, ask "Did the doctor change my blood pressure medication?", and let go:
   - The LED goes red while held, then amber.
   - The tab plays the answer and the LED turns blue.
   - When it finishes, the LED goes back to white.
5. Tap the button to hear the doctor's words again. Tap again to stop.

## What to check on first run

- **Microphone level:** the bridge logs the length of each question. Listen to what the server heard in the speaker tab's log ("heard …"). If it's poor, raise or lower `magnification` in `M5.Mic.config()` before `M5.Mic.begin()`.
- **Beep and record switching:** the mic and speaker share one I²S port (M5Unified's own example says they can't run at the same time). Each beep briefly switches to the speaker. If the start of questions gets clipped, shorten the beep or start recording before it.
- **Frame timing:** blocks are 100 ms (3,200 bytes) each. If the bridge reports choppy audio, check that `M5.Mic.record()` returns `true` about 10 times a second.
- **Wi-Fi:** the Atom only does 2.4 GHz. Phone hotspots sometimes default to 5 GHz.
