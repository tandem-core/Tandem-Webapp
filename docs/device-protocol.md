# Tandem device: Atom Echo + Raspberry Pi

How the physical prototype talks to the Tandem backend. The browser stand-in at `/device` uses the same server protocol, so the voice experience can be built and rehearsed before the hardware arrives.

## Start on a laptop

The first prototype runs everything on one laptop. The Pi comes later.

```
Atom Echo ──Wi-Fi, WebSocket──▶ bridge (npm run atom-bridge, port 8765) ──HTTP──▶ Tandem backend (npm run dev, port 3000)
                                   │
                                   └──WebSocket──▶ browser tab /device?atom=<id> ──▶ laptop speaker / amplified speaker
```

1. Start the backend:

   ```bash
   npm run dev
   ```

2. Start the bridge:

   ```bash
   npm run atom-bridge
   ```

3. Open `http://localhost:3000/device?atom=atom-echo-1` and click **Enable sound**. Browsers only play audio after a click on the page. This tab is the speaker and status display.
4. Point the Atom at `ws://<laptop address>:8765/atom` and have it send `{"type":"hello","device":"atom-echo-1"}`.

To test without the Atom, stream a spoken question through the same messages the firmware will send:

```bash
npm run atom-sim -- --device atom-echo-1 --say "When do I need my blood test?" --say "yes"
```

It prints each light change the real LED would show.

Measured through the simulator on the laptop (from release to the answer being ready to play):
- blood-pressure question: 2.8 s
- blood-test question: 3.6 s
- spoken "yes": 0.4 s

The tab plays "Let me check what the doctor said" during the wait.

**Demo network:** venue Wi-Fi often blocks devices from talking to each other. Use a phone hotspot or travel router, and give the laptop a fixed address, or use its `.local` name. Turn off sleep and screen lock.

**Raspberry Pi 4 (2 GB):**
- **As the speaker:** run Chromium in kiosk mode on `/device?atom=…`, with the bridge on the Pi or the laptop. The backend stays on the laptop.
- **As everything:** build on the laptop (`npm run build`), copy the result over, and run `npm start` and the bridge. Don't build or run the development server on a 2 GB Pi. This hasn't been measured on a Pi yet.

## Roles

| Part | Does | Doesn't |
|---|---|---|
| **M5Stack Atom Echo** | Button, microphone, status light, start/stop beeps on its own speaker | Store audio, decide anything, play answers |
| **Bridge** (`scripts/atom-bridge.mjs`, on the laptop or Pi) | Collects the Atom's audio into a WAV, sends turns to the backend, passes actions to the speaker, sets the Atom's light | Hold conversation logic |
| **Speaker** (a `/device?atom=…` browser tab for now) | Plays phrases, answers and clips; reports busy/idle | Decide anything |
| **Tandem backend** (on the Pi) | Transcribes the question, picks the visit, writes the answer, cuts clips, makes speech, runs the medication rules | Know which hardware it's talking to |
| **Cloud** | Claude (answers), Deepgram (speech in and out) | — |

All conversation logic lives in the backend (`lib/voice.mjs`). The Atom and the Pi's speaker service follow its instructions. The phone app can move onto the same endpoint later.

## The one-button gestures

| Gesture | When | Meaning |
|---|---|---|
| **Hold** (≥ 350 ms), speak, release | Idle | Ask a question |
| **Hold**, say "yes" or "no", release | After "Would you like me to ask your caregiver, Lisa…?" | Answer the offer |
| **Hold** | While something is playing | Stop it and ask a new question |
| **Tap** (< 350 ms) | While something is playing | Stop (handled on the Pi; the server isn't told) |
| **Tap** | Idle | Hear the doctor's words again |

## Status light (Atom's RGB LED)

| State | Colour | Set by |
|---|---|---|
| Ready | dim white | Pi, after the last action |
| Listening | red | Atom, as soon as the hold starts |
| Thinking | amber, pulsing | Pi, from release until the first sound |
| Speaking / playing | blue | Pi |
| Waiting for yes/no | green, pulsing | Pi, when the last action is `listen: yes_no` |
| Problem | amber, solid | Pi (no network, server error) |

## Atom Echo → Pi

The ESP32-PICO-D4 has no PSRAM, so the Atom can't buffer a whole question. A second of 16 kHz, 16-bit mono audio is 32 KB. It streams audio to the Pi while the button is held.

Proposed transport: a **WebSocket** from the Atom to the Pi speaker service (`ws://tandem-pi.local:8765/atom`). WebSocket libraries for ESP32 Arduino are simpler than chunked HTTP uploads.

Atom → Pi:
```
{"type":"hello","device":"atom-echo-1"}     on connect
{"type":"hold_start"}                       button held past 350 ms
<binary frames>                             raw PCM, s16le, 16 kHz, mono, ~100 ms per frame
{"type":"hold_end"}                         button released
{"type":"tap"}                              short press
```

Pi → Atom:
```
{"type":"led","state":"ready|listening|thinking|speaking|yes_no|problem"}
```

The Atom plays its own start and stop beeps on press and release, so feedback doesn't depend on the network. The Pi speaker plays everything else.

### An Atom with its own speaker (Atom VoiceS3R)

The Atom VoiceS3R has a codec, an amplifier and PSRAM, so it can play the answers itself and no speaker tab is needed. It says so in its hello:

```
{"type":"hello","device":"atom-voice-1","speaker":true}
```

The bridge then decodes each action's audio with ffmpeg and streams it down the same socket, about a second ahead of real time:

```
<binary frames>                             raw PCM, s16le, 16 kHz, mono (bridge → Atom)
{"type":"audio_end"}                        nothing more to send (bridge → Atom)
{"type":"played"}                           the buffer has drained (Atom → bridge)
{"type":"audio_stop"}                       drop what's buffered: a tap or a new hold (bridge → Atom)
```

While the answer is being prepared the bridge waits 0.8 s, plays "Let me check what the doctor said", then streams soft ticks until the answer starts.

**Recording a conversation.** A double-press (two short presses within 400 ms) starts a recording session, standing in for a second button. The bridge plays "Now recording", the Atom streams its microphone until the next press, and the bridge plays "Recording ended" and posts the audio to `POST /api/recordings`, the same route as the app's Record button. That transcribes it and runs the recap and medication check, so it becomes a visit that questions can be asked about. "Your recording is ready" plays when that's done (about 10 s for a 35 s recording). Sessions are capped at 30 minutes and held in the bridge's memory until uploaded.

The bridge encodes the session to Ogg Opus at 24 kbps as the audio arrives and uploads that (`audio/ogg`): about 0.17 MB a minute, so 5 MB at the 30-minute cap, against 58 MB as WAV. If the encoder fails, the WAV is uploaded instead. `BRIDGE_RECORDING_FORMAT=wav` always sends the WAV. Questions are still sent as WAV; they are 30 s at most.

```
{"type":"double"}                           double-press (Atom → bridge)
{"type":"record_start"}                     start the mic once the phrase has played (bridge → Atom)
<binary frames>                             the conversation, same format as a question (Atom → bridge)
{"type":"record_end"}                       the press that ends it (Atom → bridge)
```

A single short press now waits 400 ms to see whether a second follows before it counts as a tap.

The mic and speaker share one I²S port on this board too, so a hold stops playback before recording starts. Set `ATOM_SPEAKER=tab` on the bridge to play through a speaker tab instead. Firmware: `firmware/atom-voice-s3r`. To try the bridge side without the hardware: `npm run atom-sim -- --speaker --say "…"`.

Firmware options: custom Arduino/ESP-IDF firmware, or ESPHome. ESPHome supports the Atom Echo, but its voice features are built around Home Assistant. Custom firmware for the five messages above is likely less work than adapting that.

Hardware note: several community reports say the Atom Echo's microphone and speaker share one I²S peripheral and can't run at the same time. I haven't confirmed this against the schematic. This design doesn't need both at once (beep, then record, then beep), but the firmware has to switch between them.

## Bridge ⇄ speaker tab

The tab connects to `ws://<bridge>:8765/speaker?device=<id>`.

Bridge → speaker:
```
{"type":"paired","device":"…","atomConnected":true}
{"type":"atom","connected":false}
{"type":"listening"}                  stop playback; the button is held
{"type":"thinking","ack":true}        play the "Let me check…" phrase if ack
{"type":"actions","heard":"…","actions":[…],"timings":{…}}
{"type":"stop"}                       a tap while playing
{"type":"error","message":"…"}
```

Speaker → bridge:
```
{"type":"busy"}                       started performing actions (the Atom's light turns blue)
{"type":"idle","expect":"question"}   finished; "yes_no" turns the light green
```

The bridge only uses the busy state to decide whether a tap means stop or replay.

## Bridge → Tandem backend

1. **At start-up:** `GET /api/voice/phrases`. Download each phrase's `url` and keep it on disk. The `ack` phrase, "Let me check what the doctor said", plays the moment a question ends, before the server replies.
2. **On `hold_end`:** wrap the PCM in a WAV header, then
   `POST /api/voice/turn` as multipart: `event=question`, `audio=<wav>`, `sessionId=<last one>`.
   Play `ack` from disk while waiting.
   With `DEEPGRAM_API_KEY` set, the bridge instead streams the audio to Deepgram while the button is held and posts JSON `{"event":"question","text":…}`, which saves most of the transcription wait. It uses the model and medication names from `GET /api/voice/hints`, keeps one connection open ahead of each press, and falls back to the multipart upload when the connection opened too late or the transcript doesn't cover all the audio. `BRIDGE_LIVE_STT=off` turns this off.
3. **On `tap`:** if something is playing, stop it. Otherwise `POST /api/voice/turn` with JSON `{"event":"tap","sessionId":…}`.
4. **Response:**
   ```json
   {
     "sessionId": "…",
     "heard": "Did the doctor change my blood pressure medication?",
     "expect": "question",
     "actions": [
       { "type": "speak", "text": "From your Tuesday, November 3 recording. No, …", "url": "/api/voice/tts/96efae070953caf4ee45" },
       { "type": "play", "url": "/api/audio/fixture_doctor-visit/clip?start=15.86&end=29.7", "start": 15.86, "end": 29.7, "speaker": "Dr. Patel", "text": "Okay. Your pressure today…" },
       { "type": "listen", "expect": "question" }
     ],
     "timings": { "sttMs": 1400, "routeMs": 1000, "answerMs": 1300, "ttsMs": 4, "totalMs": 3800 }
   }
   ```
5. **Perform actions in order:**
   - `speak`: play `url`. It's MP3 that streams while it's still being generated, so start playing immediately. If `url` is null (no speech key), use a local voice for `text`.
   - `play`: play `url`, a standalone WAV of the doctor's words, already padded.
   - `listen`: set the LED to ready, or to yes/no for `expect: "yes_no"`.
6. **Playback on the Pi:** `mpv --no-video --really-quiet <url>` handles both the streamed MP3 and the WAV clips. Stop it by ending the process.

Sessions last 30 minutes after the last turn. The session holds the last clips (for tap-to-replay) and any pending yes/no offer.

## Measured timings

Spoken questions from a synthetic voice, server on the development PC, November 2026. Times run from releasing the button to the answer starting.

| Question | Transcribe | Pick visit | Answer | Speech starts | Total |
|---|---|---|---|---|---|
| Blood pressure medication | 1.4 s | 1.0 s | 1.3 s | 0.6 s | **4.3 s** |
| Clindamycin amount | 0.7 s | 1.5 s | 5.3 s | 1.4 s | **8.8 s** |
| Heartburn medicine | 0.4 s | 0.9 s | 3.9 s | 1.3 s | **6.5 s** |

The `ack` phrase (about 2 s) covers the first part of each wait. Clip cutting takes about 30 ms, plus a one-time conversion of each recording to WAV of about 0.7 s for a 5-minute MP3. Fixed phrases come from cache in about 30 ms.

These were measured on the PC, so measure again on the Pi on venue Wi-Fi. The slow steps are cloud calls, so they shouldn't change much. Writing the answer is the step to tune if waits feel long.

## Demo scripts

1. **"Did the doctor change my blood pressure medication?"** No; keep lisinopril 10 mg every morning. Then Dr. Patel's own words play. A tap replays them.
2. **"How much clindamycin is he supposed to take?"** On the imported Whisper transcript: "The recording gives two different amounts… confirm with the pharmacist", then both moments play. (On a Deepgram transcript of the same clip, Tandem instead says the amount was corrected during the visit.)
3. **"When do I need to get my blood test?"** Before December 14; Dr. Patel's words play. Then "Would you like me to ask your caregiver, Lisa, to help with this?". Hold and say "yes". Lisa's request is created, and it shows on her helper page and on Mary's home screen.

## Not built yet

- A headless speaker for the Pi. For now the speaker is a browser tab; a Pi without a screen could play `mpv` from the bridge instead.
- The Atom Echo firmware.
- Notifying Lisa. The request is created, but she isn't messaged; for the demo, show her helper page on a phone.
- An offline replay mode for venue outages.
- Authentication between devices and the backend.
