// Connects a physical Tandem button (M5Stack Atom Echo) to the Tandem backend
// and to a speaker, which on a laptop is a browser tab showing /device.
//
//   npm run atom-bridge
//
// Atom Echo   --ws /atom-->     bridge  --HTTP-->  Tandem backend (/api/voice/turn)
// /device tab <--ws /speaker--  bridge
//
// The Atom has no PSRAM, so it streams audio while the button is held; the
// bridge collects it, wraps it as WAV, and sends one turn to the backend. The
// backend decides what to say and play; the speaker tab performs it. The bridge
// relays state back to the Atom's light. It holds no conversation logic.
//
// An Atom that says it has a speaker (the Atom VoiceS3R) plays the answers
// itself: the bridge decodes each action's audio with ffmpeg and streams it as
// PCM. No speaker tab is needed then.
//
// Settings (environment):
//   BRIDGE_PORT   WebSocket port (default 8765)
//   TANDEM_URL    backend (default http://localhost:3000)
//   TANDEM_PASSWORD   the backend's shared password, if it has one (proxy.js)
//   ATOM_SPEAKER  "tab" plays through the speaker tab even if the Atom has a speaker
//   DEEPGRAM_API_KEY  if set, questions are transcribed while the button is held
//   BRIDGE_LIVE_STT   "off" sends the recording to the backend to transcribe instead
//   BRIDGE_RECORDING_FORMAT  "wav" uploads recorded conversations uncompressed instead of as Opus
import { spawn } from "node:child_process";
import { Readable } from "node:stream";
import WebSocket, { WebSocketServer } from "ws";
import ffmpegPath from "ffmpeg-static";
import { opusEncoder, OPUS_TYPE } from "../lib/opus.mjs";

const PORT = Number(process.env.BRIDGE_PORT ?? 8765);
const TANDEM_URL = (process.env.TANDEM_URL ?? "http://localhost:3000").replace(/\/$/, "");
// Sent with every request to the backend. Any username is accepted.
const AUTH = process.env.TANDEM_PASSWORD ? { Authorization: `Basic ${Buffer.from(`bridge:${process.env.TANDEM_PASSWORD}`).toString("base64")}` } : {};
const backend = (path, init = {}) => fetch(`${TANDEM_URL}${path}`, { ...init, headers: { ...AUTH, ...init.headers } });
const SAMPLE_RATE = 16000; // Atom → bridge audio: s16le, 16 kHz, mono
const MIN_AUDIO_SECONDS = 0.3;
const MAX_AUDIO_SECONDS = 30;
// A recording session (double-press, then a press to end).
const MIN_SESSION_SECONDS = 2;
const MAX_SESSION_SECONDS = 30 * 60;
const COMPRESS_RECORDINGS = process.env.BRIDGE_RECORDING_FORMAT !== "wav";
const BYTES_PER_SECOND = SAMPLE_RATE * 2;
const FRAME_BYTES = BYTES_PER_SECOND / 10;
// How far ahead of real time to send answer audio. The Atom buffers 4 s.
const LEAD_SECONDS = 1;
const USE_ATOM_SPEAKER = process.env.ATOM_SPEAKER !== "tab";
// Quiet after the button is released, before "Let me check what the doctor said".
const ACK_DELAY_SECONDS = 0.8;
// Soft ticks while the answer is being prepared. Sent only just ahead of real
// time so few are buffered on the Atom when the answer is ready.
const TICK_LEAD_SECONDS = 0.3;
const TICK_GAP_SECONDS = [0.33, 0.5]; // random spacing within this range
const TICK_LEVEL = 2200; // out of 32767
// What the Atom buffers before it starts playing, plus a margin.
const ATOM_START_SECONDS = 0.5;
// A turn takes a few seconds. Past this, a slow link is treated as no link.
const TURN_TIMEOUT_MS = 45_000;

// device id -> { atom, speakers:Set, sessionId, frames:[], recording, speakerBusy, expect }
const devices = new Map();
const device = (id) => {
  if (!devices.has(id)) devices.set(id, { id, atom: null, speakers: new Set(), sessionId: null, frames: [], recording: false, speakerBusy: false, expect: "question", session: null, atomSpeaker: false, playGen: 0, turnSeq: 0, ackEndsAt: 0, onPlayed: null });
  return devices.get(id);
};

const log = (id, msg) => console.log(`${new Date().toLocaleTimeString()} [${id}] ${msg}`);
const send = (ws, msg) => ws && ws.readyState === 1 && ws.send(JSON.stringify(msg));
const toSpeakers = (d, msg) => d.speakers.forEach((s) => send(s, msg));
const led = (d, state) => send(d.atom, { type: "led", state });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const viaAtom = (d) => USE_ATOM_SPEAKER && d.atomSpeaker && d.atom;
const idleLed = (d) => led(d, d.expect === "yes_no" ? "yes_no" : "ready");

// --- Playing on the Atom's speaker ---------------------------------------------

// Drops the bass the Atom's small speaker can't reproduce and compresses speech
// lightly, which raises the mean level by 1 to 3 dB on the visit recordings.
// A stronger version (3 kHz lift, speechnorm, about 10 dB of gain) with the
// Atom at full volume was louder but scratchy and unpleasant to listen to
// (November 2026), so more loudness has to come from a bigger speaker.
// BRIDGE_SPEECH_FILTER=off skips it.
const SPEECH_FILTER =
  process.env.BRIDGE_SPEECH_FILTER === "off"
    ? []
    : ["-af", "highpass=f=200,acompressor=threshold=0.1:ratio=3:attack=10:release=200:makeup=2,alimiter=limit=0.89:level=disabled"];

/**
 * ffmpeg decoding a URL (streamed MP3 or WAV) to s16le 16 kHz mono on stdout.
 * Node fetches the audio and pipes it in. ffmpeg-static is statically linked,
 * and its own lookup can't resolve host names (only addresses such as
 * 127.0.0.1), so a backend on the internet would play nothing. Fetching here
 * also sends the password.
 */
function decoder(url) {
  const p = spawn(ffmpegPath, ["-loglevel", "error", "-i", "pipe:0", ...SPEECH_FILTER, "-f", "s16le", "-ac", "1", "-ar", String(SAMPLE_RATE), "pipe:1"], { stdio: ["pipe", "pipe", "inherit"] });
  const abort = new AbortController();
  p.stdin.on("error", () => {}); // ffmpeg killed mid-stream (playback replaced)
  p.on("exit", () => abort.abort());
  (url.startsWith(TANDEM_URL) ? backend(url.slice(TANDEM_URL.length), { signal: abort.signal }) : fetch(url, { signal: abort.signal }))
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      Readable.fromWeb(res.body).on("error", () => p.stdin.end()).pipe(p.stdin);
    })
    .catch((err) => {
      if (!abort.signal.aborted) console.error(`couldn't fetch ${url}: ${err.message}`);
      p.stdin.end();
    });
  return p;
}

let phraseList; // promise of the backend's fixed phrases
const phraseCache = new Map(); // key -> promise of that phrase as PCM, or null

/** One of the backend's fixed phrases as PCM, decoded once and kept. */
function phrasePcm(key) {
  if (!phraseCache.has(key)) {
    phraseCache.set(
      key,
      (async () => {
        phraseList ??= backend("/api/voice/phrases").then((r) => r.json());
        const url = (await phraseList).phrases?.[key]?.url;
        if (!url) return null;
        const chunks = [];
        for await (const c of decoder(new URL(url, TANDEM_URL).href).stdout) chunks.push(c);
        return Buffer.concat(chunks);
      })().catch(() => {
        // The backend may not be up yet; try again next time.
        phraseCache.delete(key);
        phraseList = undefined;
        return null;
      }),
    );
  }
  return phraseCache.get(key);
}
const loadAck = () => phrasePcm("ack");
// "offline" and "error" are needed exactly when the backend may not answer, so
// they're fetched while it still does.
const PRELOAD = ["ack", "now_recording", "finished_recording", "recording_ready", "recording_failed", "offline", "error"];

// Durations and pacing use a clock that never jumps. The Pi has no clock
// battery, so its time of day steps forward when the network time arrives
// shortly after boot; paced against that, playback sent audio with no delay
// and the Atom dropped the connection.
const now = () => performance.now();

const silence = (seconds) => Buffer.alloc(Math.round(seconds * SAMPLE_RATE) * 2);

/** One soft tick: a 900 Hz burst that dies away within about 15 ms. */
const TICK = (() => {
  const n = Math.round(SAMPLE_RATE * 0.02);
  const buf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const t = i / SAMPLE_RATE;
    const attack = Math.min(1, t / 0.0008);
    buf.writeInt16LE(Math.round(TICK_LEVEL * attack * Math.exp(-t / 0.004) * Math.sin(2 * Math.PI * 900 * t)), i * 2);
  }
  return buf;
})();

/** A sine with a short fade-in and a long fade-out, at about the Atom's beep level. */
function tone(freq, seconds) {
  const n = Math.round(SAMPLE_RATE * seconds);
  const buf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const env = Math.min(1, i / (SAMPLE_RATE * 0.01)) * Math.min(1, (n - i) / (n * 0.6));
    buf.writeInt16LE(Math.round(7000 * env * Math.sin((2 * Math.PI * freq * i) / SAMPLE_RATE)), i * 2);
  }
  return buf;
}

/** Played when a question fails and the spoken explanation can't be fetched. */
const FAILED_TONES = Buffer.concat([660, 523, 392].flatMap((f) => [tone(f, 0.15), silence(0.06)]));

/** Endless ticks at slightly uneven spacing; ends when the playback is replaced. */
async function* ticks() {
  const [min, max] = TICK_GAP_SECONDS;
  for (;;) yield Buffer.concat([silence(min + Math.random() * (max - min)), TICK]);
}

/**
 * Streams sources to the Atom in order, a little ahead of real time. A source
 * is a URL, a PCM buffer, or an async iterable of PCM buffers. With `final`,
 * waits for the Atom to report it has played everything, then marks the device
 * idle. A newer playback or a stop bumps d.playGen, which ends this one.
 * @returns {Promise<boolean>} false if it was replaced or stopped part-way
 */
async function playOnAtom(d, sources, { final = true, status = "speaking", onFirstFrame = null } = {}) {
  const gen = ++d.playGen;
  const live = () => d.playGen === gen && d.atom?.readyState === 1;
  d.speakerBusy = true;
  led(d, status);
  let sent = 0;
  let startedAt = 0;
  const ahead = () => sent / BYTES_PER_SECOND - (now() - startedAt) / 1000;
  const push = async (buf, lead = LEAD_SECONDS) => {
    for (let off = 0; off < buf.length; off += FRAME_BYTES) {
      startedAt ||= now();
      if (ahead() > lead) await sleep((ahead() - lead) * 1000);
      if (!live()) return;
      const frame = buf.subarray(off, off + FRAME_BYTES);
      d.atom.send(frame);
      if (!sent) onFirstFrame?.();
      sent += frame.length;
    }
  };
  for (const src of sources) {
    if (!live()) break;
    if (Buffer.isBuffer(src)) {
      await push(src);
      continue;
    }
    if (typeof src !== "string") {
      for await (const buf of src) {
        if (!live()) break;
        await push(buf, TICK_LEAD_SECONDS);
      }
      continue;
    }
    const p = decoder(src);
    let carry = Buffer.alloc(0); // samples are two bytes; chunks can split one
    try {
      for await (const chunk of p.stdout) {
        if (!live()) break;
        const buf = carry.length ? Buffer.concat([carry, chunk]) : chunk;
        const even = buf.length - (buf.length % 2);
        await push(buf.subarray(0, even));
        carry = buf.subarray(even);
      }
    } catch (err) {
      log(d.id, `couldn't play ${src}: ${err.message}`);
    } finally {
      p.kill();
    }
  }
  if (!live()) return false;
  if (!final) return true;
  send(d.atom, { type: "audio_end" });
  await new Promise((resolve) => {
    d.onPlayed = resolve;
    setTimeout(resolve, (Math.max(ahead(), 0) + 3) * 1000).unref();
  });
  if (d.playGen !== gen) return false;
  d.speakerBusy = false;
  idleLed(d);
  return true;
}

/** Plays a fixed phrase on the Atom if nothing else is using it. */
async function say(d, key) {
  const pcm = await phrasePcm(key);
  if (pcm && viaAtom(d) && !d.speakerBusy && !d.recording && !d.session) playOnAtom(d, [pcm]);
}

// --- Transcribing while the button is held ---------------------------------------
// The question's audio goes to Deepgram's streaming API as it arrives, so the
// text is ready within a few hundred ms of release. Sending the whole recording
// after release took 0.6 to 1.8 s (measured November 2026). If anything goes
// wrong here the recording is sent to the backend as before.

const LIVE_STT = Boolean(process.env.DEEPGRAM_API_KEY) && process.env.BRIDGE_LIVE_STT !== "off";
const LIVE_FINAL_MS = 1500; // after release, how long to wait for the last words
const LIVE_SETTLE_MS = 300; // the connection must have been open this long, plus half the length of any burst
const LIVE_TAIL_SECONDS = 0.15; // audio the results may leave unaccounted for

// The backend's model and medication names, so the text matches what it would produce.
let sttSettings = { model: "nova-3-medical", keyterms: [] };
async function refreshSttSettings() {
  if (!LIVE_STT) return;
  try {
    const data = await (await backend("/api/voice/hints")).json();
    if (data?.model) sttSettings = { model: data.model, keyterms: data.keyterms ?? [] };
  } catch {
    // keep the last settings; the backend may not be up yet
  }
}

/** Opens the connection the next question will use. */
function standBy(d) {
  d.standby?.cancel();
  d.standby = LIVE_STT && d.atom ? liveTranscript() : null;
}

/** One question's streaming transcription: send(frame) while held, then finish() for the text or null. */
function liveTranscript() {
  const url = new URL("wss://api.deepgram.com/v1/listen");
  for (const [k, v] of Object.entries({ model: sttSettings.model, encoding: "linear16", sample_rate: SAMPLE_RATE, channels: 1, smart_format: "true", endpointing: "false" })) url.searchParams.set(k, v);
  for (const term of sttSettings.keyterms) url.searchParams.append("keyterm", term);
  const ws = new WebSocket(url, { headers: { Authorization: `Token ${process.env.DEEPGRAM_API_KEY}` } });
  const waiting = []; // frames that arrived before the connection opened
  const finals = [];
  let failed = false;
  let sentBytes = 0;
  let openedAt = 0;
  let burstSeconds = 0; // audio that queued while connecting and was sent all at once
  let coveredSeconds = 0; // how much of the audio the final results account for
  let progress = () => {}; // wakes finish() when a final result arrives
  const finalized = () => progress();
  // Opening the connection takes around a second, longer than a short question,
  // so one is opened ahead of each press and kept alive until its audio starts.
  // Deepgram closes a connection that gets neither audio nor KeepAlive for 10 s.
  let keepAlive = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ type: "KeepAlive" })), 4000);
  keepAlive.unref();
  const stopKeepAlive = () => {
    clearInterval(keepAlive);
    keepAlive = null;
  };
  ws.on("open", () => {
    openedAt = now();
    burstSeconds = waiting.reduce((n, f) => n + f.length, 0) / BYTES_PER_SECOND;
    for (const f of waiting.splice(0)) ws.send(f);
  });
  ws.on("message", (data) => {
    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (process.env.BRIDGE_DEBUG_STT) console.log("deepgram", JSON.stringify({ type: msg.type, start: msg.start, duration: msg.duration, is_final: msg.is_final, speech_final: msg.speech_final, from_finalize: msg.from_finalize, text: msg.channel?.alternatives?.[0]?.transcript }));
    if (msg.type !== "Results") return;
    const text = msg.channel?.alternatives?.[0]?.transcript;
    if (!msg.is_final) return;
    if (text) finals.push(text);
    coveredSeconds = Math.max(coveredSeconds, (msg.start ?? 0) + (msg.duration ?? 0));
    finalized();
  });
  ws.on("error", () => {
    failed = true;
    stopKeepAlive();
    finalized();
  });
  ws.on("close", () => {
    stopKeepAlive();
    finalized();
  });
  return {
    /** Still connecting or connected, so worth using for the next question. */
    usable: () => !failed && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING),
    send(frame) {
      if (keepAlive) stopKeepAlive();
      if (ws.readyState === WebSocket.OPEN) ws.send(frame);
      else if (ws.readyState === WebSocket.CONNECTING) waiting.push(frame);
      else return;
      sentBytes += frame.length;
    },
    /** @returns {Promise<string|null>} null when the text can't be trusted to be complete */
    async finish() {
      if (failed || ws.readyState !== WebSocket.OPEN) {
        ws.terminate();
        return null;
      }
      // Deepgram answers Finalize with what it has processed so far. When the
      // connection opened late and the queued audio went up in one burst, that
      // stopped short ("Did the doctor change my blood"), and finalizing again
      // cut the rest into fragments ("blood? Blood pressure? Medication?"). So
      // a late connection isn't trusted, and the results must account for all
      // the audio sent.
      if (now() - openedAt < LIVE_SETTLE_MS + burstSeconds * 500) {
        ws.terminate();
        return null;
      }
      const sentSeconds = sentBytes / BYTES_PER_SECOND;
      const complete = () => coveredSeconds >= sentSeconds - LIVE_TAIL_SECONDS;
      const deadline = now() + LIVE_FINAL_MS;
      ws.send(JSON.stringify({ type: "Finalize" }));
      while (!complete() && !failed && ws.readyState === WebSocket.OPEN && now() < deadline) {
        await Promise.race([new Promise((r) => (progress = r)), sleep(Math.max(deadline - now(), 0))]);
      }
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "CloseStream" }));
      ws.close();
      return complete() && !failed ? finals.join(" ").trim() || null : null;
    },
    cancel() {
      stopKeepAlive();
      ws.terminate();
    },
  };
}

// --- Recording sessions ----------------------------------------------------------
// A double-press records a conversation until the next press. The audio goes to
// the backend's /api/recordings, the same route as the app's Record button, so
// it becomes a visit that questions can be asked about. It is encoded to Opus
// as it arrives: a 30-minute session uploads as about 5 MB instead of 58 MB.

async function startSession(d) {
  if (d.session) return;
  d.turnSeq++;
  if (d.atomSpeaker) stopAtomPlayback(d);
  toSpeakers(d, { type: "listening" });
  const session = (d.session = { frames: [], bytes: 0, live: false, encoder: null });
  log(d.id, "recording: starting");
  if (viaAtom(d)) {
    const pcm = await phrasePcm("now_recording");
    if (d.session !== session) return;
    if (pcm && !(await playOnAtom(d, [pcm], { final: false, status: "listening" }))) {
      if (d.session === session) d.session = null;
      return;
    }
    if (d.session !== session) return;
  }
  session.live = true;
  if (COMPRESS_RECORDINGS) session.encoder = opusEncoder({ sampleRate: SAMPLE_RATE });
  d.speakerBusy = false;
  // The Atom starts its mic once the phrase has finished playing.
  send(d.atom, { type: "record_start" });
  led(d, "listening");
}

function endSession(d, { quiet = false } = {}) {
  const session = d.session;
  d.session = null;
  if (!session?.live) return;
  const pcm = Buffer.concat(session.frames);
  const seconds = pcm.length / BYTES_PER_SECOND;
  if (!quiet && viaAtom(d)) phrasePcm("finished_recording").then((p) => (p ? playOnAtom(d, [p]) : idleLed(d)));
  else idleLed(d);
  if (seconds < MIN_SESSION_SECONDS) {
    session.encoder?.cancel();
    return log(d.id, `recording: ignored ${seconds.toFixed(1)} s`);
  }
  log(d.id, `recording: ${seconds.toFixed(0)} s captured; transcribing and summarizing`);
  saveRecording(d, pcm, session.encoder);
}

async function saveRecording(d, pcm, encoder) {
  const started = now();
  try {
    // The PCM is kept until now so that a failed encode costs size, not the recording.
    const opus = await encoder?.finish().catch((err) => log(d.id, `recording: Opus encoding failed (${err.message}); sending WAV`));
    const file = opus ? new Blob([opus], { type: OPUS_TYPE }) : new Blob([wav(pcm)], { type: "audio/wav" });
    log(d.id, `recording: uploading ${(file.size / 1e6).toFixed(2)} MB as ${opus ? "Opus" : "WAV"}`);
    const form = new FormData();
    form.append("audio", file, opus ? "recording.ogg" : "recording.wav");
    const res = await backend("/api/recordings", { method: "POST", body: form });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message ?? `HTTP ${res.status}`);
    log(d.id, `recording: saved as "${data.visit?.title ?? "a new visit"}" after ${((now() - started) / 1000).toFixed(0)} s; it can be asked about now`);
    say(d, "recording_ready");
  } catch (err) {
    log(d.id, `recording: not saved: ${err.message}`);
    say(d, "recording_failed");
  }
}

function stopAtomPlayback(d) {
  d.playGen++;
  d.speakerBusy = false;
  d.onPlayed?.();
  send(d.atom, { type: "audio_stop" });
}

function wav(pcm) {
  const h = Buffer.alloc(44);
  h.write("RIFF", 0, "ascii");
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write("WAVEfmt ", 8, "ascii");
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(SAMPLE_RATE, 24);
  h.writeUInt32LE(SAMPLE_RATE * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36, "ascii");
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/**
 * @param {object} [opts]
 * @param {number} [opts.seq]      a turn number already taken with ++d.turnSeq
 * @param {number} [opts.started]  when the button was released, if earlier than now
 * @param {string} [opts.note]     added to the log line
 */
async function turn(d, body, { seq = ++d.turnSeq, started = now(), note = "" } = {}) {
  try {
    const init = body instanceof FormData ? { method: "POST", body } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
    const res = await backend("/api/voice/turn", { ...init, signal: AbortSignal.timeout(TURN_TIMEOUT_MS) });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw Object.assign(new Error(data?.error?.message ?? `HTTP ${res.status}`), { fromBackend: true });
    d.sessionId = data.sessionId;
    d.expect = data.expect;
    const replied = now();
    const t = data.timings ?? {};
    const steps = [["stt", t.sttMs], ["route", t.routeMs], ["answer", t.answerMs], ["tts", t.ttsMs]].filter(([, ms]) => ms != null).map(([k, ms]) => `${k} ${ms}`).join(", ");
    log(d.id, `heard “${data.heard ?? "(tap)"}” → ${data.actions.filter((a) => a.type !== "listen").length} action(s) in ${replied - started} ms (${[note, steps || "no model steps"].filter(Boolean).join(", ")}; server ${t.totalMs ?? "?"})`);
    if (viaAtom(d)) {
      // Let "Let me check…" finish, then drop the ticks queued behind it.
      const ackLeft = d.ackEndsAt - now();
      if (ackLeft > 0) await sleep(ackLeft);
      if (seq !== d.turnSeq) return; // a newer press replaced this turn
      send(d.atom, { type: "audio_stop" });
      const sources = data.actions.filter((a) => (a.type === "speak" || a.type === "play") && a.url).map((a) => new URL(a.url, TANDEM_URL).href);
      if (data.actions.some((a) => a.type === "speak" && !a.url)) log(d.id, "speech has no audio (no speech key?); skipped");
      playOnAtom(d, sources, { onFirstFrame: () => log(d.id, `first answer audio ${now() - replied} ms after the reply (${Math.max(ackLeft, 0)} ms of that waiting for the ack), ${now() - started} ms after release`) });
      return;
    }
    if (!d.speakers.size) {
      log(d.id, "no speaker tab connected; open /device?atom=" + d.id);
      led(d, "problem");
      return;
    }
    toSpeakers(d, { type: "actions", heard: data.heard, actions: data.actions, timings: { ...data.timings, bridgeMs: now() - started } });
  } catch (err) {
    log(d.id, `turn failed: ${err.message}`);
    led(d, "problem");
    toSpeakers(d, { type: "error", message: err.message });
    // The backend answers "no internet" itself; this is a backend that is down,
    // erroring or too slow. Without it the thinking ticks would run until the next press.
    if (viaAtom(d)) sayFailure(d, seq, err.fromBackend ? "error" : "offline");
  }
}

/** Replaces the thinking ticks with a spoken reason, after "Let me check…" has finished. */
async function sayFailure(d, seq, key) {
  // A backend that is down can't serve a phrase that wasn't preloaded.
  const pcm = await Promise.race([phrasePcm(key), sleep(3000).then(() => null)]);
  const ackLeft = d.ackEndsAt - now();
  if (ackLeft > 0) await sleep(ackLeft);
  if (seq !== d.turnSeq || !viaAtom(d)) return; // a newer press replaced this turn
  send(d.atom, { type: "audio_stop" });
  playOnAtom(d, [pcm ?? FAILED_TONES]);
}

function onAtomMessage(d, data, isBinary) {
  if (isBinary && d.session?.live) {
    if (d.session.bytes < MAX_SESSION_SECONDS * BYTES_PER_SECOND) {
      const frame = Buffer.from(data);
      d.session.frames.push(frame);
      d.session.encoder?.write(frame);
      d.session.bytes += data.length;
    }
    return;
  }
  if (isBinary) {
    if (d.recording && d.frames.reduce((n, f) => n + f.length, 0) < MAX_AUDIO_SECONDS * SAMPLE_RATE * 2) {
      const frame = Buffer.from(data);
      d.frames.push(frame);
      d.live?.send(frame);
    }
    return;
  }
  let msg;
  try {
    msg = JSON.parse(data.toString());
  } catch {
    return;
  }
  if (msg.type === "double") {
    startSession(d);
  } else if (msg.type === "record_end") {
    endSession(d);
  } else if (msg.type === "hold_start") {
    d.session?.encoder?.cancel();
    d.session = null; // a hold during "Now recording" cancels it
    d.recording = true;
    d.frames = [];
    d.live?.cancel();
    d.live = !LIVE_STT ? null : d.standby?.usable() ? d.standby : liveTranscript();
    d.standby = null;
    d.turnSeq++;
    if (d.atomSpeaker) stopAtomPlayback(d);
    toSpeakers(d, { type: "listening" }); // stops anything playing
    led(d, "listening");
  } else if (msg.type === "hold_end") {
    d.recording = false;
    const pcm = Buffer.concat(d.frames);
    d.frames = [];
    const gen = d.playGen;
    const live = d.live;
    d.live = null;
    const released = now();
    const seconds = pcm.length / (SAMPLE_RATE * 2);
    if (seconds < MIN_AUDIO_SECONDS) {
      live?.cancel();
      standBy(d);
      log(d.id, `ignored ${seconds.toFixed(2)} s of audio`);
      idleLed(d);
      toSpeakers(d, { type: "idle" });
      return;
    }
    log(d.id, `question: ${seconds.toFixed(1)} s of audio`);
    const ack = d.expect !== "yes_no";
    const seq = ++d.turnSeq;
    if (viaAtom(d)) {
      d.ackEndsAt = 0;
      loadAck().then((pcm) => {
        if (d.turnSeq !== seq || d.playGen !== gen) return; // answered or replaced already
        const lead = [silence(ACK_DELAY_SECONDS)];
        if (ack && pcm) {
          lead.push(pcm);
          d.ackEndsAt = now() + (ACK_DELAY_SECONDS + pcm.length / BYTES_PER_SECOND + ATOM_START_SECONDS) * 1000;
        }
        playOnAtom(d, [...lead, ticks()], { final: false, status: "thinking" });
      });
    } else toSpeakers(d, { type: "thinking", ack });
    led(d, "thinking");
    (async () => {
      const text = live ? await live.finish().catch(() => null) : null;
      if (d.turnSeq !== seq) return; // a newer press replaced this question
      if (text) return turn(d, { event: "question", text, sessionId: d.sessionId }, { seq, started: released, note: `live stt ${now() - released}` });
      const form = new FormData();
      form.append("event", "question");
      form.append("audio", new Blob([wav(pcm)], { type: "audio/wav" }), "question.wav");
      if (d.sessionId) form.append("sessionId", d.sessionId);
      turn(d, form, { seq, started: released, note: live ? `live stt gave nothing after ${now() - released}` : "" });
    })();
    // A recording made since the last question may have added medication names.
    refreshSttSettings().then(() => standBy(d));
  } else if (msg.type === "played") {
    d.onPlayed?.();
  } else if (msg.type === "tap") {
    if (d.speakerBusy) {
      if (viaAtom(d)) {
        d.turnSeq++;
        stopAtomPlayback(d);
        idleLed(d);
      } else toSpeakers(d, { type: "stop" });
    } else {
      d.ackEndsAt = 0;
      if (!viaAtom(d)) toSpeakers(d, { type: "thinking", ack: false });
      led(d, "thinking");
      turn(d, { event: "tap", sessionId: d.sessionId });
    }
  }
}

function onSpeakerMessage(d, data) {
  let msg;
  try {
    msg = JSON.parse(data.toString());
  } catch {
    return;
  }
  if (msg.type === "busy") {
    d.speakerBusy = true;
    led(d, "speaking");
  } else if (msg.type === "idle") {
    d.speakerBusy = false;
    if (msg.expect) d.expect = msg.expect;
    led(d, d.expect === "yes_no" ? "yes_no" : "ready");
  }
}

const wss = new WebSocketServer({ port: PORT });
wss.on("connection", (ws, req) => {
  const url = new URL(req.url, "http://bridge");
  if (url.pathname === "/atom") {
    let d = null;
    ws.on("message", (data, isBinary) => {
      if (!d) {
        // First message must be hello with the device id.
        try {
          const hello = JSON.parse(data.toString());
          if (hello.type !== "hello" || !hello.device) throw new Error();
          d = device(String(hello.device));
          d.atom?.close();
          d.atom = ws;
          d.atomSpeaker = Boolean(hello.speaker);
          log(d.id, `Atom connected${viaAtom(d) ? " (answers play on its speaker)" : ""}`);
          toSpeakers(d, { type: "atom", connected: true });
          if (viaAtom(d)) PRELOAD.forEach(phrasePcm);
          refreshSttSettings().then(() => standBy(d));
          led(d, viaAtom(d) || d.speakers.size ? "ready" : "problem");
        } catch {
          ws.close(1008, "send hello first");
        }
        return;
      }
      onAtomMessage(d, data, isBinary);
    });
    ws.on("close", () => {
      if (d?.atom === ws) {
        d.atom = null;
        standBy(d); // closes it; there is no Atom to ask a question
        if (d.session) endSession(d, { quiet: true }); // keep what was captured
        d.recording = false;
        d.playGen++;
        d.speakerBusy = false;
        d.onPlayed?.();
        log(d.id, "Atom disconnected");
        toSpeakers(d, { type: "atom", connected: false });
      }
    });
  } else if (url.pathname === "/speaker") {
    const id = url.searchParams.get("device");
    if (!id) return ws.close(1008, "device query parameter required");
    const d = device(id);
    d.speakers.add(ws);
    log(id, `speaker connected (${d.speakers.size})`);
    send(ws, { type: "paired", device: id, atomConnected: Boolean(d.atom) });
    led(d, d.expect === "yes_no" ? "yes_no" : "ready");
    ws.on("message", (data) => onSpeakerMessage(d, data));
    ws.on("close", () => {
      d.speakers.delete(ws);
      log(id, `speaker disconnected (${d.speakers.size})`);
      if (!d.speakers.size && !viaAtom(d)) led(d, "problem");
    });
  } else {
    ws.close(1008, "use /atom or /speaker");
  }
});

console.log(`Tandem bridge on ws://0.0.0.0:${PORT} (Atom: /atom, speaker tab: /speaker?device=<id>), backend ${TANDEM_URL}`);
console.log(`Open ${TANDEM_URL}/device?atom=<device id> on this laptop to use it as the speaker.`);
