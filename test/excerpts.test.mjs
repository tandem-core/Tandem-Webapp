import { test } from "node:test";
import assert from "node:assert/strict";
import { buildExcerpts } from "../lib/excerpts.mjs";

// Caption-sized lines that run topics together, like the methotrexate clip.
const conv = {
  segments: [
    "start, we need to do some monitoring tests first. Okay. Because there are some risks to starting", // 0
    "this medication. I see. Okay. So, number one, it can affect your liver. So, we will do a blood test", // 1
    "to check that first. Okay. And we'll also recommend that you don't have alcohol. Does that part make", // 2
    "sense? Yeah. Number two, it can affect your lungs. So, before you start this", // 3
    "medication, we're going to send you for a chest x-ray. Okay. Okay. And as we sort of increase the dose", // 4
    "and it reaches the desired effect, the frequency of those blood tests will be less often. Okay. Okay.", // 5
  ].map((text, i) => ({ text, start: i * 6, end: i * 6 + 6, speaker: "S" })),
};

test("the clip is the sentence holding the quote, not the neighbouring topic", () => {
  const [x] = buildExcerpts(conv, [{ line: 1, quote: "it can affect your liver. So, we will do a blood test" }]);
  assert.match(x.text, /affect your liver\. So, we will do a blood test to check that first\.$/);
  assert.doesNotMatch(x.text, /x-ray|alcohol/);
  assert.deepEqual(x.lines, [1, 2], "runs on into the next caption line to finish the sentence");
});

test("a sentence that leans on the one before takes it in, skipping backchannel", () => {
  const [x] = buildExcerpts(conv, [{ line: 1, quote: "So, we will do a blood test" }]);
  assert.equal(x.text, "So, number one, it can affect your liver. So, we will do a blood test to check that first.");
});

test("a sentence opening with \"And\" doesn't pull in the previous topic", () => {
  const [x] = buildExcerpts(conv, [{ line: 5, quote: "the frequency of those blood tests will be less often" }]);
  assert.match(x.text, /^And as we sort of increase the dose/);
  assert.doesNotMatch(x.text, /x-ray/);
});

test("a quote that isn't in the transcript plays nothing", () => {
  assert.deepEqual(buildExcerpts(conv, [{ line: 1, quote: "you need a CT scan next week" }]), []);
});

test("the top-ranked quote plays first, even after a later topic in the recording", () => {
  const ex = buildExcerpts(conv, [
    { line: 5, quote: "the frequency of those blood tests will be less often" },
    { line: 1, quote: "it can affect your liver" },
  ]);
  assert.match(ex[0].text, /frequency of those blood tests/);
  assert.match(ex[1].text, /affect your liver/);
  assert.ok(ex[0].start > ex[1].start, "importance order, not time order");
});

test("quotes in the same or touching sentences merge into one clip", () => {
  const ex = buildExcerpts(conv, [
    { line: 1, quote: "it can affect your liver" },
    { line: 2, quote: "to check that first" },
  ]);
  assert.equal(ex.length, 1);
});

test("quotes are matched despite punctuation and case; a bare line number plays the line", () => {
  const [x] = buildExcerpts(conv, [{ line: 4, quote: "Send you for a chest X-ray" }]);
  assert.match(x.text, /chest x-ray\.$/);
  const [y] = buildExcerpts(conv, [3]);
  assert.deepEqual(y.lines.includes(3), true);
});

test("a very long sentence shrinks to the quote instead of being dropped", () => {
  const long = { segments: [{ text: Array.from({ length: 80 }, (_, i) => `word${i}`).join(" ") + " the dose is fifteen milligrams daily for two weeks and more words " + Array.from({ length: 80 }, (_, i) => `tail${i}`).join(" ") + ".", start: 0, end: 90, speaker: "S" }] };
  const [x] = buildExcerpts(long, [{ line: 0, quote: "the dose is fifteen milligrams daily for two weeks" }]);
  assert.ok(x, "top-ranked quote is never dropped");
  assert.ok(x.end - x.start < 10, `shrunk to around the quote (${(x.end - x.start).toFixed(1)}s)`);
  assert.match(x.text, /fifteen milligrams daily for two weeks/);
});
