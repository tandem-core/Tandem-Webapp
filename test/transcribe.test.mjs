import { test } from "node:test";
import assert from "node:assert/strict";
import { wordsToSegments, sttProvider, transcribeRecording, TranscriptionUnavailable } from "../lib/transcribe.mjs";

const w = (word, start, speaker = 0, end = start + 0.3) => ({ word: word.toLowerCase().replace(/[.?!,]/g, ""), punctuated_word: word, start, end, speaker });

test("lines break at speaker changes and sentence ends, not mid-sentence", () => {
  const segs = wordsToSegments([
    w("I've", 0), w("written", 0.3), w("clindamycin", 0.6), w("five", 0.9), w("hundred.", 1.2),
    w("Three", 1.6), w("hundred.", 1.9), w("Oh,", 2.2), w("three", 2.5), w("hundred", 2.8), w("milligram.", 3.1),
    w("Okay.", 3.6, 1),
  ]);
  assert.deepEqual(segs.map((s) => s.text), ["I've written clindamycin five hundred.", "Three hundred. Oh, three hundred milligram.", "Okay."]);
  assert.deepEqual(segs.map((s) => s.speaker), ["SPEAKER_00", "SPEAKER_00", "SPEAKER_01"]);
  assert.equal(segs[1].start, 1.6);
  assert.equal(segs[1].end, 3.4);
});

test("long pauses and very long runs also break lines", () => {
  const paused = wordsToSegments([w("Take", 0), w("it", 0.3), w("daily", 3)]);
  assert.equal(paused.length, 2);
  const run = wordsToSegments(Array.from({ length: 65 }, (_, i) => w("word", i * 0.3)));
  assert.deepEqual(run.map((s) => s.text.split(" ").length), [30, 30, 5]);
});

test("words scored under 0.9 are kept with their line and position", () => {
  const scored = (word, start, confidence) => ({ ...w(word, start), confidence });
  const segs = wordsToSegments([
    scored("Levothyroxine.", 0, 1), scored("Okay.", 0.4, 0.999), scored("Hundred", 0.8, 0.2449), scored("micrograms.", 1.2, 0.9),
    scored("That's", 1.7, 0.82), scored("right.", 2, 1),
  ]);
  assert.deepEqual(segs.map((s) => s.text), ["Levothyroxine. Okay. Hundred micrograms.", "That's right."]);
  assert.deepEqual(segs[0].lowConfidence, [{ at: 2, word: "Hundred", confidence: 0.245 }]);
  assert.deepEqual(segs[1].lowConfidence, [{ at: 0, word: "That's", confidence: 0.82 }]);
  assert.equal("lowConfidence" in wordsToSegments([scored("Okay.", 0, 0.95)])[0], false, "left out when every word scored well");
  assert.equal("lowConfidence" in wordsToSegments([w("Okay.", 0)])[0], false, "left out when there are no scores");
});

test("provider follows the keys, and TANDEM_STT overrides", () => {
  assert.equal(sttProvider({}), null);
  assert.equal(sttProvider({ OPENAI_API_KEY: "x" }), "openai");
  assert.equal(sttProvider({ OPENAI_API_KEY: "x", DEEPGRAM_API_KEY: "y" }), "deepgram");
  assert.equal(sttProvider({ OPENAI_API_KEY: "x", DEEPGRAM_API_KEY: "y", TANDEM_STT: "openai" }), "openai");
});

test("Deepgram recording request asks for the medical model, speakers and keyterms", async () => {
  let seen;
  const fetchImpl = async (url, init) => {
    seen = { url: new URL(url), init };
    return { ok: true, json: async () => ({ results: { channels: [{ alternatives: [{ words: [w("Hello.", 0)] }] }] } }) };
  };
  const segs = await transcribeRecording(Buffer.from("x"), { mimeType: "audio/mpeg", hints: ["Ramipril"], fetchImpl, env: { DEEPGRAM_API_KEY: "k" } });
  assert.equal(seen.url.searchParams.get("model"), "nova-3-medical");
  assert.equal(seen.url.searchParams.get("diarize"), "true");
  assert.deepEqual(seen.url.searchParams.getAll("keyterm"), ["Ramipril"]);
  assert.equal(seen.init.headers.Authorization, "Token k");
  assert.deepEqual(segs.map((s) => s.text), ["Hello."]);
  await assert.rejects(transcribeRecording(Buffer.from("x"), { env: {} }), TranscriptionUnavailable);
});
