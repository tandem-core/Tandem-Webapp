// Pretends to be the Atom Echo: connects to the bridge with the same messages
// the firmware will send, streams a spoken question in real time, and prints
// the light states it's sent back. Tests the laptop path without hardware.
//
//   npm run atom-sim -- --say "Did the doctor change my blood pressure medication?"
//   npm run atom-sim -- --say "When do I need my blood test?" --say "yes"
//   npm run atom-sim -- --file question.wav --tap
//   npm run atom-sim -- --speaker --record visit.wav --wait 60
//
// Steps run in order; each waits until the speaker tab has finished (light
// back to ready or yes/no). --say needs DEEPGRAM_API_KEY to make the audio.
// --record <file> double-presses, streams the file as a recording session and
// presses again to end it; --wait <seconds> stays connected (to hear "Your
// recording is ready").
// Options: --device <id> (default atom-sim), --bridge <ws url>,
// --speaker (pretend to have a speaker, like the Atom VoiceS3R: the bridge
// streams the answer here instead of to a tab; --out <file.wav> saves it).
import { spawn } from "node:child_process";
import WebSocket from "ws";
import ffmpegPath from "ffmpeg-static";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const DEVICE = opt("--device", "atom-sim");
const BRIDGE = opt("--bridge", "ws://localhost:8765");
const SPEAKER = args.includes("--speaker");
const OUT = opt("--out", null);
const FRAME_MS = 100;
const BYTES_PER_FRAME = (16000 * 2 * FRAME_MS) / 1000;

const steps = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--say") steps.push({ say: args[++i] });
  else if (args[i] === "--file") steps.push({ file: args[++i] });
  else if (args[i] === "--tap") steps.push({ tap: true });
  else if (args[i] === "--record") steps.push({ record: args[++i] });
  else if (args[i] === "--wait") steps.push({ wait: Number(args[++i]) });
  else if (args[i] === "--device" || args[i] === "--bridge" || args[i] === "--out") i++;
}
if (!steps.length) {
  console.error('Nothing to do. Example: npm run atom-sim -- --say "What did the doctor say?"');
  process.exit(1);
}

const t0 = Date.now();
const stamp = () => `${((Date.now() - t0) / 1000).toFixed(1).padStart(5)}s`;

/** Raw s16le 16 kHz mono PCM from an audio file or an MP3 buffer, via ffmpeg. */
function toPcm(input) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, ["-loglevel", "error", "-i", typeof input === "string" ? input : "pipe:0", "-f", "s16le", "-ac", "1", "-ar", "16000", "pipe:1"]);
    const out = [];
    p.stdout.on("data", (c) => out.push(c));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg exited ${code}`))));
    if (typeof input !== "string") p.stdin.end(input);
  });
}

async function speech(text) {
  if (!process.env.DEEPGRAM_API_KEY) throw new Error("--say needs DEEPGRAM_API_KEY (or use --file)");
  const res = await fetch("https://api.deepgram.com/v1/speak?model=aura-2-orion-en&encoding=mp3", {
    method: "POST",
    headers: { Authorization: `Token ${process.env.DEEPGRAM_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) throw new Error(`Deepgram speak ${res.status}`);
  return toPcm(Buffer.from(await res.arrayBuffer()));
}

const ws = new WebSocket(`${BRIDGE}/atom`);
let lastLed = null;
const ledWaiters = [];
// --speaker: what a real Atom would be playing, at real time from the first frame.
let recordStarted = null;
const heard = [];
let playStart = 0;
let playBytes = 0;
ws.on("message", (data, isBinary) => {
  if (isBinary) {
    if (!playBytes) {
      playStart = Date.now();
      console.log(`${stamp()}  speaker: audio starts`);
    }
    playBytes += data.length;
    heard.push(Buffer.from(data));
    return;
  }
  const msg = JSON.parse(data.toString());
  if (msg.type === "record_start") {
    // A real Atom starts its mic when the phrase has played out.
    const left = Math.max(0, playStart + (playBytes / 32000) * 1000 - Date.now());
    playBytes = 0;
    setTimeout(() => recordStarted?.(), left);
  } else if (msg.type === "audio_stop") {
    if (playBytes) console.log(`${stamp()}  speaker: stopped`);
    playBytes = 0;
  } else if (msg.type === "audio_end") {
    const seconds = playBytes / 32000;
    const left = Math.max(0, playStart + seconds * 1000 - Date.now());
    setTimeout(() => {
      console.log(`${stamp()}  speaker: played ${seconds.toFixed(1)} s`);
      playBytes = 0;
      ws.send(JSON.stringify({ type: "played" }));
    }, left);
  }
  if (msg.type === "led") {
    if (msg.state !== lastLed) console.log(`${stamp()}  light: ${msg.state}`);
    lastLed = msg.state;
    for (const w of [...ledWaiters]) if (w.states.includes(msg.state)) { ledWaiters.splice(ledWaiters.indexOf(w), 1); w.resolve(msg.state); }
  }
});
const waitForLed = (states, ms = 120000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ledWaiters.splice(ledWaiters.indexOf(w), 1);
      reject(new Error(`no ${states.join("/")} light within ${ms / 1000}s`));
    }, ms);
    // A pending timeout must not keep the process alive after the last step.
    timer.unref();
    const w = { states, resolve: (s) => { clearTimeout(timer); resolve(s); } };
    ledWaiters.push(w);
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

ws.on("open", async () => {
  try {
    ws.send(JSON.stringify({ type: "hello", device: DEVICE, ...(SPEAKER && { speaker: true }) }));
    console.log(`${stamp()}  connected to ${BRIDGE} as ${DEVICE}`);
    await sleep(300);
    if (lastLed === "problem" && !SPEAKER) console.log("         (no speaker tab yet: open /device?atom=" + DEVICE + " and click Enable sound)");

    for (const step of steps) {
      if (step.wait) {
        console.log(`${stamp()}  waiting ${step.wait} s`);
        await sleep(step.wait * 1000);
        continue;
      }
      if (step.tap) {
        console.log(`${stamp()}  tap`);
        ws.send(JSON.stringify({ type: "tap" }));
      } else if (step.record) {
        const pcm = await toPcm(step.record);
        console.log(`${stamp()}  double-press`);
        const go = new Promise((resolve) => (recordStarted = resolve));
        ws.send(JSON.stringify({ type: "double" }));
        await go;
        console.log(`${stamp()}  recording ${step.record} (${(pcm.length / 32000).toFixed(1)} s)`);
        for (let off = 0; off < pcm.length; off += BYTES_PER_FRAME) {
          ws.send(pcm.subarray(off, off + BYTES_PER_FRAME));
          await sleep(FRAME_MS);
        }
        ws.send(JSON.stringify({ type: "record_end" }));
        console.log(`${stamp()}  press: recording ended`);
      } else {
        const pcm = step.say ? await speech(step.say) : await toPcm(step.file);
        console.log(`${stamp()}  hold: ${step.say ? `“${step.say}”` : step.file} (${(pcm.length / 32000).toFixed(1)} s)`);
        ws.send(JSON.stringify({ type: "hold_start" }));
        for (let off = 0; off < pcm.length; off += BYTES_PER_FRAME) {
          ws.send(pcm.subarray(off, off + BYTES_PER_FRAME));
          await sleep(FRAME_MS); // real time, like the microphone
        }
        ws.send(JSON.stringify({ type: "hold_end" }));
        console.log(`${stamp()}  release`);
      }
      // Wait for the turn to start, then for the speaker to finish.
      await waitForLed(["thinking", "speaking"], 15000).catch(() => {});
      const end = await waitForLed(["ready", "yes_no", "problem"]);
      if (end === "problem") {
        if (!SPEAKER) throw new Error("bridge reported a problem (is the speaker tab open, and the backend running?)");
        // With a speaker the bridge says what went wrong; stay to hear it.
        console.log(`${stamp()}  bridge reported a problem`);
        await waitForLed(["ready", "yes_no"], 60000).catch(() => {});
      }
      await sleep(500);
    }
    if (OUT && heard.length) {
      const { writeFileSync } = await import("node:fs");
      const pcm = Buffer.concat(heard);
      const h = Buffer.alloc(44);
      h.write("RIFF", 0);
      h.writeUInt32LE(36 + pcm.length, 4);
      h.write("WAVEfmt ", 8);
      h.writeUInt32LE(16, 16);
      h.writeUInt16LE(1, 20);
      h.writeUInt16LE(1, 22);
      h.writeUInt32LE(16000, 24);
      h.writeUInt32LE(32000, 28);
      h.writeUInt16LE(2, 32);
      h.writeUInt16LE(16, 34);
      h.write("data", 36);
      h.writeUInt32LE(pcm.length, 40);
      writeFileSync(OUT, Buffer.concat([h, pcm]));
      console.log(`${stamp()}  saved ${OUT}`);
    }
    console.log(`${stamp()}  done`);
    ws.close();
  } catch (err) {
    console.error(`${stamp()}  ${err.message}`);
    ws.close();
    process.exitCode = 1;
  }
});
ws.on("error", (err) => {
  console.error(`Can't reach the bridge at ${BRIDGE}: ${err.message}. Start it with: npm run atom-bridge`);
  process.exitCode = 1;
});
