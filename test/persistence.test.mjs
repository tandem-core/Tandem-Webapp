// Storage with a database and a Blob store, as on Vercel. PGlite stands in for
// Postgres (the same SQL runs), and an in-memory object stands in for Blob.
// The files under the data folder play the demo dataset underneath.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";

const dir = await mkdtemp(join(tmpdir(), "tandem-db-"));
process.env.TANDEM_DATA_DIR = dir;
// Neither is dialled: useQuery and useBlobClient replace both connections.
process.env.DATABASE_URL = "postgres://tandem.invalid/test";
process.env.BLOB_READ_WRITE_TOKEN = "test";
// No speech service, so voice turns don't reach the network.
process.env.DEEPGRAM_API_KEY = "";
process.env.OPENAI_API_KEY = "";

const demo = { id: "fixture:demo", title: "Demo visit", recordedAt: "2026-11-01T10:00:00.000Z", segments: [] };
await mkdir(join(dir, "conversations"), { recursive: true });
await mkdir(join(dir, "recaps"), { recursive: true });
await writeFile(join(dir, "conversations", "fixture_demo.json"), JSON.stringify(demo));
await writeFile(join(dir, "recaps", "fixture_demo.json"), JSON.stringify({ conversationId: demo.id, headline: "from the file" }));
await writeFile(join(dir, "app.json"), JSON.stringify({ requests: [{ id: "seeded", token: "t".repeat(24), conversationId: demo.id, status: "requested", updatedAt: "2026-11-01T00:00:00.000Z" }] }));
await writeFile(join(dir, "voice-cache.json"), JSON.stringify([{ key: "when is my blood test", heard: "When is my blood test?", actions: [], at: "2026-11-01T00:00:00.000Z" }]));

const pg = new PGlite();
const docstore = await import("../lib/docstore.mjs");
docstore.useQuery((text, params) => pg.query(text, params).then((r) => r.rows));

const blobs = new Map();
let gets = 0;
const blob = await import("../lib/blobstore.mjs");
blob.useBlobClient({
  put: async (pathname, data, opts) => {
    assert.equal(opts.access, "private");
    blobs.set(pathname, { data: Buffer.from(data), contentType: opts.contentType });
    return { pathname };
  },
  get: async (pathname) => {
    gets++;
    const b = blobs.get(pathname);
    return b ? { statusCode: 200, stream: new Blob([b.data]).stream(), blob: { contentType: b.contentType, size: b.data.length } } : null;
  },
});

const store = await import("../lib/store.mjs");
const appState = await import("../lib/db.mjs");

test("storage switches on the database and Blob settings", () => {
  assert.equal(docstore.usingDatabase(), true);
  assert.equal(docstore.usingDatabase({}), false);
  assert.equal(docstore.usingDatabase({ POSTGRES_URL: "postgres://x" }), true);
  assert.equal(docstore.usingDatabase({ DATABASE_URL: "postgres://x", TANDEM_STORAGE: "files" }), false);
  assert.equal(blob.usingBlob({ BLOB_STORE_ID: "store_1" }), true);
  assert.equal(blob.usingBlob({}), false);
});

test("new records go to the database and are read over the files beneath them", async () => {
  const recorded = { id: "upload:new", title: "Recorded conversation", recordedAt: "2026-11-30T10:00:00.000Z", segments: [] };
  assert.equal(await store.saveConversation(recorded), null);
  assert.equal(existsSync(join(dir, "conversations", "upload_new.json")), false, "no file written");

  let ids = (await store.listConversations()).map((c) => c.id).sort();
  assert.deepEqual(ids, ["fixture:demo", "upload:new"]);

  await store.saveConversation({ ...recorded, title: "Knee pain with Dr. Smith" });
  await store.saveConversation({ ...demo, title: "Demo visit, renamed" });
  ids = (await store.listConversations()).map((c) => `${c.id}=${c.title}`).sort();
  assert.deepEqual(ids, ["fixture:demo=Demo visit, renamed", "upload:new=Knee pain with Dr. Smith"]);
  assert.equal((await store.loadConversation("upload:new")).title, "Knee pain with Dr. Smith");
  assert.equal(JSON.parse(await readFile(join(dir, "conversations", "fixture_demo.json"), "utf8")).title, "Demo visit", "the file is left as it was");
});

test("visits get recaps and checks from the database, or from files when it has none", async () => {
  await store.saveRecap({ conversationId: "upload:new", headline: "from the database" });
  await store.saveMedications({ conversationId: "upload:new", medications: [{ id: "med-1", ownerAnswer: null }] });
  const visits = await store.listVisits();
  assert.deepEqual(visits.map((v) => v.slug), ["upload_new", "fixture_demo"], "newest first");
  assert.equal(visits[0].recap.headline, "from the database");
  assert.equal(visits[0].medications.medications[0].id, "med-1");
  assert.equal(visits[1].recap.headline, "from the file");
  assert.equal(visits[1].medications, null);
  assert.equal((await store.loadRecap("fixture:demo")).headline, "from the file");
  assert.equal(await store.loadMedications("fixture:none"), null);
});

test("an owner's answer on a demo visit is kept without touching its file", async () => {
  await mkdir(join(dir, "medications"), { recursive: true });
  await writeFile(join(dir, "medications", "fixture_demo.json"), JSON.stringify({ conversationId: demo.id, medications: [{ id: "med-1", suggestion: { name: "lansoprazole" }, ownerAnswer: null }] }));
  const { answerMedicationName } = await import("../lib/medication-answers.mjs");
  await answerMedicationName(demo.id, "med-1", "yes");
  assert.equal((await store.loadMedications(demo.id)).medications[0].ownerAnswer.answer, "yes");
  assert.equal(JSON.parse(await readFile(join(dir, "medications", "fixture_demo.json"), "utf8")).medications[0].ownerAnswer, null);
});

test("help requests made on two server instances at once are both kept", async () => {
  const make = (helperId) =>
    appState.createRequest({ conversationId: demo.id, followUpId: "f1", helper: { id: helperId, name: helperId }, message: "", includeHeadline: false, snapshot: { title: "t" } });
  const [a, b] = await Promise.all([make("lisa"), make("david")]);
  const all = await appState.listRequests();
  assert.deepEqual(all.map((r) => r.id).sort(), [a.id, b.id, "seeded"].sort(), "starts from the file's requests and keeps both new ones");
  await appState.updateRequestStatus(a.token, "accepted");
  assert.equal((await appState.getRequestByToken(a.token)).status, "accepted");
  await assert.rejects(appState.updateRequestStatus(a.token, "requested"), /Can't go from accepted/);
  assert.equal(JSON.parse(await readFile(join(dir, "app.json"), "utf8")).requests.length, 1, "the file is left as it was");
});

test("a webhook delivery is seen once", async () => {
  assert.equal(await store.markDeliverySeen("delivery-1"), true);
  assert.equal(await store.markDeliverySeen("delivery-1"), false);
  assert.equal(existsSync(join(dir, "seen-deliveries.json")), false);
});

test("a recording kept in Blob is downloaded to this server once, then read from disk", async () => {
  const { saveRecordingAudio } = blob;
  const { audioFile, hasAudio } = await import("../lib/audio.mjs");
  const bytes = Buffer.from("OggS fake opus bytes");
  const conversation = { id: "upload:blob", audioBlob: await saveRecordingAudio("recordings/upload_blob.ogg", bytes, "audio/ogg") };
  assert.equal(hasAudio(conversation), true);
  gets = 0;
  const [first, second] = await Promise.all([audioFile(conversation), audioFile(conversation)]);
  assert.equal(first.type, "audio/ogg");
  assert.deepEqual(await readFile(first.path), bytes);
  assert.equal(second.path, first.path);
  assert.equal(gets, 1, "one download for two requests");
  await audioFile(conversation);
  assert.equal(gets, 1, "later requests use the copy on disk");
  assert.ok(!(await readdir(join(dir, "audio"))).some((f) => f.endsWith(".tmp")), "no partial files left");
  assert.equal(await audioFile({ id: "upload:none" }), null);
});

test("a voice session started on one instance is continued from the database", async () => {
  const { handleTurn } = await import("../lib/voice.mjs");
  const clip = { start: 10, end: 14, speaker: "Dr. Smith", text: "Take it with food." };
  await docstore.putDoc("voice-session", "s1", { id: "s1", last: { slug: "fixture_demo", clips: [clip] }, pending: null, touchedAt: Date.now() });
  const replay = await handleTurn({ sessionId: "s1", event: "tap" });
  assert.deepEqual(replay.actions.filter((a) => a.type === "play").map((a) => a.text), ["Take it with food."]);
  assert.ok((await docstore.getDoc("voice-session", "s1")).touchedAt >= Date.now() - 5000, "saved again after the turn");

  await docstore.putDoc("voice-session", "old", { id: "old", last: { slug: "fixture_demo", clips: [clip] }, pending: null, touchedAt: Date.now() - 31 * 60 * 1000 });
  const expired = await handleTurn({ sessionId: "old", event: "tap" });
  assert.equal(expired.actions.some((a) => a.type === "play"), false, "a session older than 30 minutes starts over");
});

test("concurrent read-modify-writes all land", async () => {
  let runs = 0;
  const bump = () => docstore.updateDoc("counter", "c", async (doc) => {
    runs++;
    return { body: { n: (doc?.n ?? 0) + 1 } };
  });
  await Promise.all(Array.from({ length: 6 }, bump));
  assert.equal((await docstore.getDoc("counter", "c")).n, 6);
  assert.ok(runs > 6, `writes that lost the race were retried (${runs} runs for 6 writes)`);
});

test("old documents of a kind can be cleared", async () => {
  await docstore.putDoc("voice-session", "stale", { id: "stale" });
  await pg.query("UPDATE tandem_documents SET updated_at = now() - interval '2 hours' WHERE kind = 'voice-session' AND id = 'stale'");
  await docstore.deleteOlderThan("voice-session", 30 * 60 * 1000);
  assert.equal(await docstore.getDoc("voice-session", "stale"), null);
  assert.ok(await docstore.getDoc("voice-session", "s1"), "recent sessions stay");
});

test("saved answers for offline replay are kept in the database, starting from the file", async () => {
  const { rememberTurn, findCachedTurn } = await import("../lib/voice-cache.mjs");
  await rememberTurn("Did the doctor change my heartburn medicine?", [{ type: "speak", text: "Yes." }]);
  assert.equal((await findCachedTurn("did they change my heartburn medicine")).heard, "Did the doctor change my heartburn medicine?");
  assert.equal((await findCachedTurn("when is my blood test")).heard, "When is my blood test?", "the file's entries are carried over");
  assert.equal(JSON.parse(await readFile(join(dir, "voice-cache.json"), "utf8")).length, 1, "the file is left as it was");
});
