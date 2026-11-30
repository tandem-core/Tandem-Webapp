# Atom VoiceS3R firmware

Turns the M5Stack Atom VoiceS3R into Tandem's button, microphone and speaker:
- **Hold** streams the microphone to the bridge.
- **Tap** replays the doctor's words, or stops playback.
- **Double-press** records a conversation until the next press. It's saved as a new visit that can be asked about.
- **Answers** arrive from the bridge as PCM and play on the Atom's speaker.

The board has no status LED. It plays tones instead: one low tone at power-on, a rising pair when the bridge connects, a tone when a hold starts and a lower one on release.

The protocol is in [docs/device-protocol.md](../../docs/device-protocol.md).

**Status: running on one Atom VoiceS3R** (November 2026): questions, answers on its speaker and tap-to-replay work. The bridge side can be tested without hardware using `npm run atom-sim -- --speaker`.

The first flash over the factory firmware needs download mode (step 3). Later uploads reset the board themselves.

## Build and flash (PlatformIO)

1. Install PlatformIO Core:

   ```bash
   pip install platformio
   ```

2. Copy `include/config.example.h` to `include/config.h`. Fill in the Wi-Fi network (2.4 GHz only), the address of the computer running the bridge, and a device ID.
3. Plug the Atom in with a USB-C data cable and upload from this folder:

   ```bash
   pio run -t upload
   ```

   If the upload can't find the board, put it in download mode: hold the side button until the internal green LED lights, then release.

Flashing replaces the factory USB-audio firmware. M5Stack's "Atom VoiceS3R Factory UAC Firmware Easyloader" restores it.

## Test

1. Start the backend and the bridge:

   ```bash
   npm run dev
   ```

   ```bash
   npm run atom-bridge
   ```

   Allow Node through the Windows firewall on private networks when asked; the Atom connects in on port 8765.
2. Power the Atom. After the rising pair of beeps the bridge log shows `Atom connected (answers play on its speaker)`.
3. Hold the button, ask "Did the doctor change my blood pressure medication?", and let go. "Let me check what the doctor said" plays first, then the answer.
4. Tap to hear the doctor's words again. Tap while it's playing to stop.

`pio device monitor` shows the Wi-Fi and bridge connection messages over USB.

## What to check on first run

- **Board detection:** M5Unified picks the codec pins by detecting the board. If there's no power-on beep, that detection is the first thing to look at.
- **Microphone level:** the bridge logs what the server heard. If it's poor, set `magnification` in `M5.Mic.config()` before `M5.Mic.begin()`.
- **Clipped starts:** the press beep plays before the mic starts, since the two share one I2S port. Shorten the beep if the first word gets cut.
- **Choppy answers:** the Atom buffers 4 s and the bridge sends 1 s ahead (`LEAD_SECONDS` in `scripts/atom-bridge.mjs`). Raise the lead on a poor Wi-Fi link.
