import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Point both stores at a throwaway directory before they load.
const dir = await mkdtemp(join(tmpdir(), "tandem-test-"));
process.env.TANDEM_DATA_DIR = dir;
const db = await import("../lib/db.mjs");
const store = await import("../lib/store.mjs");
const review = await import("../lib/review.mjs");
const { fromFixture } = await import("../lib/conversation.mjs");
const { finalizeRecap } = await import("../lib/recap.mjs");

const helper = { id: "lisa", name: "Lisa" };
const snapshot = { title: "Get blood work", detail: "Fasting", when: "before Dec 14", dueBy: "2026-12-14", headline: null };
const newRequest = () => db.createRequest({ conversationId: "c1", followUpId: "followUp-1", helper, message: "Help?", includeHeadline: false, snapshot });

test("request moves requested -> accepted -> done and keeps history", async () => {
  const r = await newRequest();
  assert.equal(r.status, "requested");
  assert.ok(r.token.length >= 20);
  await db.updateRequestStatus(r.token, "accepted");
  const done = await db.updateRequestStatus(r.token, "done", "Booked Dec 9, 8am");
  assert.equal(done.status, "done");
  assert.equal(done.helperNote, "Booked Dec 9, 8am");
  assert.deepEqual(done.history.map((h) => h.status), ["requested", "accepted", "done"]);
  assert.equal((await db.getRequestByToken(r.token)).status, "done");
});

test("disallowed transitions and unknown tokens are rejected", async () => {
  const r = await newRequest();
  await assert.rejects(db.updateRequestStatus(r.token, "done"), /requested to done/);
  await db.updateRequestStatus(r.token, "declined", "Traveling");
  await assert.rejects(db.updateRequestStatus(r.token, "accepted"), /declined to accepted/);
  await assert.rejects(db.updateRequestStatus("nope".repeat(6), "accepted"), /not found/);
  assert.equal(await db.getRequestByToken("short"), null);
});

test("concurrent writes are not lost", async () => {
  await db.resetAppState();
  await Promise.all(Array.from({ length: 10 }, newRequest));
  assert.equal((await db.listRequests()).length, 10);
  const onDisk = JSON.parse(await readFile(join(dir, "app.json"), "utf8"));
  assert.equal(onDisk.requests.length, 10);
});

test("owner edits keep the original and hidden items drop out", async () => {
  const fixture = JSON.parse(await readFile(new URL("../fixtures/doctor-visit.json", import.meta.url), "utf8"));
  const conversation = fromFixture("doctor-visit", fixture);
  await store.saveConversation(conversation);
  const recap = finalizeRecap(conversation, {
    headline: "h",
    followUps: [{ title: "Blood work", detail: "d", dueBy: "2026-12-14", when: "before December 14", status: "to_do", delegable: true, confidence: "stated_clearly", evidence: [5] }],
    instructions: [{ text: "Sit first", confidence: "stated_clearly", evidence: [3] }],
    unchanged: [],
    openQuestions: [],
  });
  await store.saveRecap(recap);

  await review.editRecapItem(conversation.id, "followUp-1", { title: "Fasting blood work at Quest", dueBy: "2027-01-01" });
  await review.hideRecapItem(conversation.id, "instruction-1");
  const visit = await store.getVisit(store.slugFor(conversation.id));
  const f = visit.recap.followUps[0];
  assert.equal(f.title, "Fasting blood work at Quest");
  assert.equal(f.original.title, "Blood work");
  assert.equal(f.dueBy, "2026-12-14", "dueBy is not owner-editable through this path");
  assert.equal(review.visibleItems(visit.recap, "instructions").length, 0);
});
