import { test } from "node:test";
import assert from "node:assert/strict";
import { ackFor } from "../lib/ack.mjs";

test("repeats the topic back, in the second person", () => {
  assert.equal(ackFor("What did the doctor say about my blood work?"), "Let me see what the doctor said about your blood work.");
  assert.equal(ackFor("what did they tell me about the chest x-ray again"), "Let me see what was said about the chest x-ray.");
});

test("names a known medicine or the next appointment", () => {
  assert.equal(ackFor("How often do I take the methotrexate?", { medicines: ["methotrexate"] }), "Let me check what was said about methotrexate.");
  assert.equal(ackFor("When is my next appointment?"), "Let me check when your next appointment is.");
});

test("picks the topic out of what/which questions", () => {
  assert.equal(ackFor("What is my arthritis medicine?"), "Let me check what was said about your arthritis medicine.");
  assert.equal(ackFor("What arthritis medicine was I prescribed?"), "Let me check what was said about your arthritis medicine.");
});

test("falls back to a general phrase for vague or long topics", () => {
  assert.equal(ackFor("What did the doctor say?"), "Let me check what the doctor said.");
  const general = ackFor("What did they say about it?");
  assert.doesNotMatch(general, /about it/);
  assert.doesNotMatch(ackFor("Tell me about the thing she said near the end when we were talking about my knee and the stairs"), /stairs/);
});
