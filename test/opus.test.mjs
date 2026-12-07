import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import ffmpegPath from "ffmpeg-static";
import { opusEncoder } from "../lib/opus.mjs";

const RATE = 16000;

/** A tone that wanders in pitch and level, so the encoder has something to encode. */
function pcm(seconds) {
  const buf = Buffer.alloc(Math.round(seconds * RATE) * 2);
  for (let i = 0; i < buf.length / 2; i++) {
    const t = i / RATE;
    const level = 6000 * (0.6 + 0.4 * Math.sin(2 * Math.PI * 3 * t));
    buf.writeInt16LE(Math.round(level * Math.sin(2 * Math.PI * (220 + 80 * Math.sin(2 * Math.PI * 0.7 * t)) * t)), i * 2);
  }
  return buf;
}

function decode(file) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, ["-loglevel", "error", "-i", "pipe:0", "-f", "s16le", "-ac", "1", "-ar", String(RATE), "pipe:1"]);
    const out = [];
    p.stdout.on("data", (c) => out.push(c));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg exited ${code}`))));
    p.stdin.end(file);
  });
}

test("frames written as they arrive come back as an Ogg Opus file of the same length", async () => {
  const source = pcm(5);
  const encoder = opusEncoder({ sampleRate: RATE });
  const frame = RATE * 2 * 0.1;
  for (let off = 0; off < source.length; off += frame) encoder.write(source.subarray(off, off + frame));
  const file = await encoder.finish();

  assert.equal(file.toString("ascii", 0, 4), "OggS");
  assert.ok(file.includes("OpusHead"), "has an Opus header");
  assert.ok(file.length < source.length / 5, `compressed: ${file.length} of ${source.length} bytes`);
  const seconds = (await decode(file)).length / (RATE * 2);
  assert.ok(Math.abs(seconds - 5) < 0.1, `decodes to ${seconds.toFixed(2)} s`);
});

test("a missing ffmpeg is reported by finish, not by write", async () => {
  const encoder = opusEncoder({ ffmpeg: "no-such-ffmpeg-binary" });
  encoder.write(pcm(0.1));
  await assert.rejects(encoder.finish());
});

test("no ffmpeg for this platform is reported by finish", async () => {
  const encoder = opusEncoder({ ffmpeg: null });
  encoder.write(pcm(0.1));
  await assert.rejects(encoder.finish());
});

test("a cancelled encoder ignores further audio and rejects", async () => {
  const encoder = opusEncoder();
  encoder.write(pcm(0.5));
  encoder.cancel();
  encoder.write(pcm(0.5));
  await assert.rejects(encoder.finish(), /cancelled/);
});
