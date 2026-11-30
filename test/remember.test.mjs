import { test } from "node:test";
import assert from "node:assert/strict";
import { routeQuestion, pickOption, choicePrompt } from "../lib/remember.mjs";

const visits = [
  { slug: "newest", conversation: { title: "Heartburn medicine review", recordedAt: "2026-11-03T15:00:00Z" }, recap: { headline: "h", followUps: [] } },
  { slug: "older", conversation: { title: "Blood pressure refill check", recordedAt: "2026-10-20T15:00:00Z" }, recap: { headline: "h", followUps: [] } },
];

const fake = (data) => ({
  messages: { create: async () => ({ stop_reason: "end_turn", usage: {}, content: [{ type: "text", text: JSON.stringify({ reason: "r", ...data }) }] }) },
});

test("a health question with no recording picked goes to the most recent visit", async () => {
  const r = await routeQuestion("Should I take a vitamin D supplement?", visits, { today: "2026-11-07", client: fake({ topic: "health", visitNumber: null }) });
  assert.equal(r.visit.slug, "newest");
});

test("a question unrelated to health gets no visit", async () => {
  const r = await routeQuestion("What's the weather tomorrow?", visits, { today: "2026-11-07", client: fake({ topic: "other", visitNumber: null }) });
  assert.equal(r.visit, null);
});

test("an explicit pick is kept, and an out-of-range number falls back for health questions", async () => {
  assert.equal((await routeQuestion("q", visits, { client: fake({ topic: "health", visitNumber: 2 }) })).visit.slug, "older");
  assert.equal((await routeQuestion("q", visits, { client: fake({ topic: "health", visitNumber: 9 }) })).visit.slug, "newest");
});


test("a question that fits several visits returns them as choices, newest first", async () => {
  const r = await routeQuestion("What did they say about ibuprofen?", visits, { client: fake({ topic: "health", visitNumber: 1, otherMatches: [2] }) });
  assert.deepEqual(r.choices.map((v) => v.slug), ["newest", "older"]);
  const clarified = await routeQuestion("q", visits, { clarification: "the blood pressure one", client: fake({ topic: "health", visitNumber: 2, otherMatches: [1] }) });
  assert.deepEqual(clarified.choices, [], "after the owner has chosen, no second round of choosing");
});

const options = [
  { slug: "a", title: "Heartburn medicine review", recordedAt: "2026-11-03T15:00:00Z" },
  { slug: "b", title: "Starting methotrexate for arthritis", recordedAt: "2026-10-27T15:00:00Z" },
  { slug: "c", title: "Blood pressure refill check", recordedAt: "2026-10-20T15:00:00Z" },
];

test("pickOption understands ordinals, dates and topic words", () => {
  assert.equal(pickOption("the first one", options).slug, "a");
  assert.equal(pickOption("Second.", options).slug, "b");
  assert.equal(pickOption("the most recent", options).slug, "a");
  assert.equal(pickOption("October 20th", options).slug, "c");
  assert.equal(pickOption("November", options).slug, "a");
  assert.equal(pickOption("the methotrexate one", options).slug, "b");
  assert.equal(pickOption("the blood pressure visit", options).slug, "c");
  assert.equal(pickOption("October", options), null, "two visits in October");
  assert.equal(pickOption("hmm, not sure", options), null);
});

test("choicePrompt reads the visits out by date and topic", () => {
  assert.equal(
    choicePrompt(options.slice(0, 2)),
    "That came up in more than one visit. Do you mean your November 3 visit about heartburn medicine review, or your October 27 visit about starting methotrexate for arthritis?",
  );
});
