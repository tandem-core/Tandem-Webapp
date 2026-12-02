import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = await mkdtemp(join(tmpdir(), "tandem-voice-"));
process.env.TANDEM_DATA_DIR = dir;
delete process.env.DEEPGRAM_API_KEY; // devices fall back to their own speech
const { classifyYesNo, handleTurn } = await import("../lib/voice.mjs");
const { sliceWav, wavHeader, readWavLayout, LEAD_IN, TAIL, TRAILING_SILENCE, FADE_IN } = await import("../lib/clips.mjs");

test("yes/no recognises short spoken replies and nothing else", () => {
  for (const t of ["Yes", "yeah, go ahead", "Okay.", "Sure", "Yes please"]) assert.equal(classifyYesNo(t), "yes", t);
  for (const t of ["No", "No thanks.", "not now", "Cancel"]) assert.equal(classifyYesNo(t), "no", t);
  for (const t of ["When is my next appointment?", "", "Is it okay to drive?"]) assert.equal(classifyYesNo(t), null, t);
});

test("sliceWav cuts a padded, block-aligned excerpt with a valid header", async () => {
  const fmt = { channels: 1, sampleRate: 16000, byteRate: 32000, blockAlign: 2, bitsPerSample: 16 };
  const pcm = Buffer.alloc(32000 * 10); // 10 s
  for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(Math.floor(i / 32000), i); // sample value = second index
  const path = join(dir, "t.wav");
  await writeFile(path, Buffer.concat([wavHeader(fmt, pcm.length), pcm]));

  const clip = await sliceWav(path, 4, 6);
  const layout = await readWavLayout(path);
  assert.equal(layout.dataSize, pcm.length);
  const seconds = clip.readUInt32LE(40) / 32000;
  assert.ok(Math.abs(seconds - (2 + LEAD_IN + TAIL + TRAILING_SILENCE)) < 0.001, `${seconds}s`);
  assert.equal(clip.readUInt32LE(40) % 2, 0);
  assert.equal(clip.readInt16LE(44), 0, "fades in from silence");
  const afterFade = 44 + Math.ceil(FADE_IN * 16000) * 2 + 2;
  assert.equal(clip.readInt16LE(afterFade), 3, "full level after the fade: second 3 (4s minus lead-in)");
  assert.equal(clip.readInt16LE(clip.length - 2), 0, "ends in silence");

  const tail = await sliceWav(path, 9.5, 12);
  const expected = 10 - (9.5 - LEAD_IN) + TRAILING_SILENCE;
  assert.ok(Math.abs(tail.readUInt32LE(40) / 32000 - expected) < 0.001, "clamped to the end of the recording");
  await assert.rejects(sliceWav(path, 20, 25), RangeError);
});

test("a tap with nothing played yet gives a spoken hint and a listen action", async () => {
  const r = await handleTurn({ event: "tap" });
  assert.ok(r.sessionId);
  assert.equal(r.actions[0].type, "speak");
  assert.match(r.actions[0].text, /nothing to play/i);
  assert.equal(r.actions[0].url, null, "no TTS key: the device speaks the text itself");
  assert.deepEqual(r.actions.at(-1), { type: "listen", expect: "question" });
  await assert.rejects(handleTurn({ event: "dance" }), /Unknown event/);
});

test("offline cache matches reworded questions and declines unrelated ones", async () => {
  const { rememberTurn, findCachedTurn } = await import("../lib/voice-cache.mjs");
  await rememberTurn("Did the doctor change my blood pressure medication?", [{ type: "speak", text: "No.", url: null }]);
  await rememberTurn("When do I need to get my blood test?", [{ type: "speak", text: "Before Dec 14.", url: null }]);
  assert.equal((await findCachedTurn("did they change my blood pressure pill"))?.actions[0].text, "No.");
  assert.equal((await findCachedTurn("when's my blood test"))?.actions[0].text, "Before Dec 14.");
  assert.equal(await findCachedTurn("What is the capital of France?"), null);
  assert.equal(await findCachedTurn("what did the doctor say"), null, "only filler words: no match");
});

test("the offer to ask family and its confirmation are whole sentences", async () => {
  const { familyPhrases } = await import("../lib/voice.mjs");
  const title = "Book your next check-in in about six months";

  const good = familyPhrases({ helperName: "Jessica", action: "Book your six-month check-in.", title });
  assert.equal(good.offer, "Would you like me to see if Jessica can book your six-month check-in?");
  assert.equal(good.done, "Okay. I've asked Jessica to book your six-month check-in.");
  assert.equal(familyPhrases({ helperName: "Jessica", action: "to bring your medicine list", title }).done, "Okay. I've asked Jessica to bring your medicine list.");

  // Actions that wouldn't fit after "can" / "to" fall back to the title as its own sentence.
  for (const action of [null, "", "booking your check-in", "ask Jessica to book it", "help with the check-in", "help booking"]) {
    const p = familyPhrases({ helperName: "Jessica", action, title });
    assert.equal(p.offer, `Still to do from this visit: ${title}. Would you like me to ask Jessica to take care of it?`, String(action));
    assert.equal(p.done, "Okay. I've asked Jessica to take care of it.");
    assert.doesNotMatch(p.offer + p.done, /help with:/);
  }
});
