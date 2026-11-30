import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = await mkdtemp(join(tmpdir(), "tandem-audio-"));
process.env.TANDEM_DATA_DIR = dir;
const { parseRange, localAudio, hasAudio, downloadPocketAudio } = await import("../lib/audio.mjs");
const { createPocketClient } = await import("../lib/pocket.mjs");

test("parseRange handles open, closed, suffix and bad ranges", () => {
  assert.deepEqual(parseRange("bytes=0-", 100), { start: 0, end: 99 });
  assert.deepEqual(parseRange("bytes=10-19", 100), { start: 10, end: 19 });
  assert.deepEqual(parseRange("bytes=90-500", 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange("bytes=-10", 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange("bytes=100-", 100), { unsatisfiable: true });
  assert.equal(parseRange(null, 100), null);
  assert.equal(parseRange("bytes=0-1,5-6", 100), null, "multi-range falls back to the full file");
});

test("pocket client finds the signed URL under any likely field", async () => {
  for (const data of ["https://s3/a.mp3", { url: "https://s3/a.mp3" }, { audio_url: "https://s3/a.mp3" }, { signedUrl: "https://s3/a.mp3" }]) {
    const pocket = createPocketClient("pk_test", { fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ success: true, data }) }) });
    const r = await pocket.getAudioUrl("rec_1", { expiresIn: 600 });
    assert.equal(r.url, "https://s3/a.mp3");
  }
  const empty = createPocketClient("pk_test", { fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: { foo: 1 } }) }) });
  await assert.rejects(empty.getAudioUrl("rec_1"), /No audio URL/);
});

test("downloadPocketAudio saves with the extension from Content-Type and is found locally", async () => {
  const conversation = { id: "pocket:rec_9", source: "pocket", sourceId: "rec_9" };
  assert.equal(localAudio(conversation.id), null);
  const client = { getAudioUrl: async () => ({ url: "https://s3.example/x/rec_9?sig=abc", expiresAt: Date.now() + 3600e3 }) };
  const fetchImpl = async () => ({ ok: true, status: 200, headers: new Headers({ "content-type": "audio/mp4" }), arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer });
  const path = await downloadPocketAudio(conversation, { client, fetchImpl });
  assert.match(path, /pocket_rec_9\.m4a$/);
  assert.deepEqual([...(await readFile(path))], [1, 2, 3]);
  assert.equal(localAudio(conversation.id).type, "audio/mp4");
});

test("hasAudio: local file, or a Pocket recording when a key is configured", async () => {
  await mkdir(join(dir, "audio"), { recursive: true });
  await writeFile(join(dir, "audio", "fixture_x.wav"), "x");
  assert.equal(hasAudio({ id: "fixture:x", source: "fixture" }), true);
  assert.equal(hasAudio({ id: "fixture:y", source: "fixture" }), false);
  const saved = process.env.POCKET_API_KEY;
  process.env.POCKET_API_KEY = "pk_test";
  assert.equal(hasAudio({ id: "pocket:none", source: "pocket" }), true);
  delete process.env.POCKET_API_KEY;
  assert.equal(hasAudio({ id: "pocket:none", source: "pocket" }), false);
  if (saved) process.env.POCKET_API_KEY = saved;
});

test("generated demo audio, if present, covers every fixture timestamp", async () => {
  if (!existsSync("fixtures/doctor-visit.wav")) return;
  const fixture = JSON.parse(await readFile("fixtures/doctor-visit.json", "utf8"));
  const wav = await readFile("fixtures/doctor-visit.wav");
  const seconds = wav.readUInt32LE(40) / wav.readUInt32LE(28);
  const last = fixture.segments.at(-1);
  assert.ok(last.end <= seconds, `last line ends at ${last.end}s but audio is ${seconds}s`);
  for (const [i, s] of fixture.segments.entries()) {
    assert.ok(s.end > s.start, `segment ${i} has positive length`);
    if (i) assert.ok(s.start >= fixture.segments[i - 1].end, `segment ${i} doesn't overlap the previous one`);
  }
});
