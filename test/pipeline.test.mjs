import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { verifyPocketSignature, deliveryKey } from "../lib/webhook.mjs";
import { fromPocketWebhook, fromPocketRecording, fromFixture, transcriptText } from "../lib/conversation.mjs";
import { createPocketClient } from "../lib/pocket.mjs";

// Abridged from https://docs.heypocketai.com/docs/api/webhooks
const webhookPayload = {
  event: "summary.completed",
  timestamp: "2026-02-18T12:00:00.000Z",
  user: { id: "user_abc123" },
  recording: { id: "rec_abc123", title: "Team Standup", duration: 1800, language: "English", recordingAt: "2026-02-17T15:02:00.000Z" },
  summarizations: {
    sum_456: {
      processingStatus: "completed",
      updatedAt: "2026-02-18T12:00:05.000Z",
      v2: {
        summary: { markdown: "## Key Decisions", bulletPoints: ["Ship v2 by Friday"] },
        actionItems: { actionItems: [{ title: "Ship v2 by Friday", dueDate: "2026-02-20", isCompleted: false }] },
      },
    },
  },
  transcript: [
    { speaker: "SPEAKER_01", text: "Sounds good.", start: 3.6, end: 5 },
    { speaker: "SPEAKER_00", speakerName: "Alice", text: "Let's ship Friday.", start: 0, end: 3.5 },
  ],
  speakers: { SPEAKER_00: { name: "Alice", speakerId: "spk_abc123" } },
};

function sign(body, secret, ts) {
  return createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
}

test("accepts a correctly signed delivery", () => {
  const body = JSON.stringify(webhookPayload);
  const ts = String(Date.now());
  const result = verifyPocketSignature({ rawBody: body, signature: sign(body, "s3cret", ts), timestamp: ts, secret: "s3cret" });
  assert.deepEqual(result, { ok: true });
});

test("rejects a tampered body, wrong secret, and stale timestamp", () => {
  const body = JSON.stringify(webhookPayload);
  const ts = String(Date.now());
  const sig = sign(body, "s3cret", ts);
  assert.equal(verifyPocketSignature({ rawBody: body + " ", signature: sig, timestamp: ts, secret: "s3cret" }).ok, false);
  assert.equal(verifyPocketSignature({ rawBody: body, signature: sig, timestamp: ts, secret: "other" }).ok, false);
  const old = String(Date.now() - 10 * 60 * 1000);
  assert.equal(verifyPocketSignature({ rawBody: body, signature: sign(body, "s3cret", old), timestamp: old, secret: "s3cret" }).ok, false);
  assert.equal(verifyPocketSignature({ rawBody: body, signature: undefined, timestamp: ts, secret: "s3cret" }).ok, false);
});

test("duplicate deliveries share a key; different events do not", () => {
  assert.equal(deliveryKey(webhookPayload), deliveryKey(structuredClone(webhookPayload)));
  assert.notEqual(deliveryKey(webhookPayload), deliveryKey({ ...webhookPayload, event: "summary.regenerated" }));
});

test("normalizes a webhook payload into a conversation", () => {
  const c = fromPocketWebhook(webhookPayload);
  assert.equal(c.id, "pocket:rec_abc123");
  assert.equal(c.segments[0].text, "Let's ship Friday.", "segments sorted by start time");
  assert.equal(c.segments[0].speakerName, "Alice");
  assert.equal(c.segments[1].speakerName, null);
  assert.deepEqual(c.vendorSummary.actionItems, [{ title: "Ship v2 by Friday", dueDate: "2026-02-20", done: false }]);
});

test("normalizes a REST recording (transcript.segments, snake_case dates)", () => {
  const c = fromPocketRecording({
    id: "rec_1",
    title: "Visit",
    recording_at: "2026-11-03T15:00:00Z",
    duration: 60,
    transcript: { segments: [{ speaker: "SPEAKER_00", speakerName: "Dr", text: " Hello ", start: 0, end: 1 }, { speaker: "SPEAKER_01", text: "", start: 1, end: 2 }] },
    summarizations: null,
  });
  assert.equal(c.recordedAt, "2026-11-03T15:00:00Z");
  assert.equal(c.segments.length, 1, "empty segments dropped");
  assert.equal(c.segments[0].text, "Hello");
  assert.equal(c.vendorSummary, null);
});

test("doctor-visit fixture evidence indices point at the right lines", async () => {
  const fixture = JSON.parse(await readFile(new URL("../fixtures/doctor-visit.json", import.meta.url), "utf8"));
  const c = fromFixture("doctor-visit", fixture);
  const at = (i) => c.segments[i].text;
  assert.match(at(5), /December fourteenth/);
  assert.match(at(8), /December twenty-first/);
  assert.match(at(2), /lisinopril/);
  assert.match(at(10), /drive/);
  assert.match(transcriptText(c), /^\[0\] 0:00 Dr\. Patel:/);
});

test("pocket client sends bearer auth and surfaces HTTP errors", async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url: String(url), auth: init.headers.Authorization });
    return { ok: false, status: 401, json: async () => ({ success: true, error: "bad key", error_code: "unauthorized" }) };
  };
  const pocket = createPocketClient("pk_test", { fetchImpl: fakeFetch });
  await assert.rejects(pocket.listRecordings({ limit: 5 }), { status: 401, code: "unauthorized" });
  assert.equal(calls[0].auth, "Bearer pk_test");
  assert.match(calls[0].url, /\/public\/recordings\?page=1&limit=5$/);
  assert.throws(() => createPocketClient("sk_wrong"));
});
