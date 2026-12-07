# Atom VoiceS3R firmware

Turns the M5Stack Atom VoiceS3R into Tandem's button, microphone and speaker:
- **Hold** streams the microphone to the bridge.
- **Tap** replays the doctor's words, or stops playback.
- **Double-press** records a conversation until the next press. It's saved as a new visit that can be asked about.
- **Answers** arrive from the bridge as PCM and play on the Atom's speaker.

The board has no status LED. It plays tones instead:

| Sound | Meaning |
|---|---|
| One low tone | Powered on |
| One short beep every few seconds | No Wi-Fi: none of its networks is in range (or the hotspot is 5 GHz only) |
| Two short beeps every few seconds | On Wi-Fi, but the bridge isn't answering. Normal for the first minute while the Pi starts |
| Rising pair | Connected to the bridge; ready |
| Falling pair | Lost the bridge; the searching beeps follow |
| A tone on press, a lower one on release | A question is being recorded |
| Three falling tones after a question | The bridge couldn't reach the backend and couldn't fetch the spoken explanation |

While it's disconnected, the Atom looks the bridge's `.local` name up again every 10 s, so a Pi that comes back on a new address is found without restarting the Atom.

The Atom and the Pi choose Wi-Fi separately: the Atom starts on the strongest saved network, the Pi goes by NetworkManager's priority. Where several saved networks are in range they can split up, so the Atom checks. If the Pi doesn't answer for 30 s and another saved network is in range, the Atom moves to it, and keeps going round the saved networks in range until it finds the Pi. With only one saved network in range it stays put and waits.

When a question fails, the bridge stops the thinking ticks and says why: "I can't reach Tandem right now…" if the backend didn't answer within 45 s or couldn't be reached, "Sorry, something went wrong…" if it returned an error. The backend gives the same "can't reach" answer itself when it has no internet.

The protocol is in [docs/device-protocol.md](../../docs/device-protocol.md).

**Status: running on one Atom VoiceS3R** (November 2026): questions, answers on its speaker and tap-to-replay work. The bridge side can be tested without hardware using `npm run atom-sim -- --speaker`.

The first flash over the factory firmware needs download mode (step 3). Later uploads reset the board themselves.

## Build and flash (PlatformIO)

1. Install PlatformIO Core:

   ```bash
   pip install platformio
   ```

2. Copy `include/config.example.h` to `include/config.h`. Fill in up to three Wi-Fi networks (2.4 GHz only), the address of the computer running the bridge, and a device ID. A phone hotspot works if it's on 2.4 GHz: on an iPhone turn on Maximize Compatibility under Personal Hotspot; on Android choose the 2.4 GHz band. Save the same networks on the Pi, since the Atom can only reach it on a network both know.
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
