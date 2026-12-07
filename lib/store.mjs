// Conversations, recaps and medication checks. Files under DATA_DIR by default.
// With a database (lib/docstore.mjs), new and changed records go there, and the
// files, which on Vercel are the demo dataset copied into /tmp, are read
// underneath them: a record in the database replaces the file with the same id.
import { mkdir, readFile, writeFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { DATA_DIR } from "./datadir.mjs";
import { usingDatabase, getDoc, listDocs, putDoc, insertIfAbsent } from "./docstore.mjs";

function safe(id) {
  return id.replace(/[^a-zA-Z0-9_.-]/g, "_");
}

async function readJsonFile(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
}

async function writeJsonFile(dir, name, body) {
  await mkdir(dir, { recursive: true });
  const path = join(dir, `${safe(name)}.json`);
  await writeFile(path, JSON.stringify(body, null, 2));
  return path;
}

/** Records from files with database records of the same key laid over them. */
function overlay(fromFiles, fromDb, key) {
  const byKey = new Map(fromFiles.map((r) => [key(r), r]));
  for (const r of fromDb) byKey.set(key(r), r);
  return [...byKey.values()];
}

/** @returns {Promise<string|null>} the file written, or null when saved to the database */
export async function saveConversation(conversation) {
  if (usingDatabase()) {
    await putDoc("conversation", conversation.id, conversation);
    return null;
  }
  return writeJsonFile(join(DATA_DIR, "conversations"), conversation.id, conversation);
}

export async function saveRaw(kind, id, body) {
  if (usingDatabase()) {
    await putDoc("raw", `${kind}/${id}`, body);
    return null;
  }
  return writeJsonFile(join(DATA_DIR, "raw", kind), id, body);
}

export async function listConversations() {
  const dir = join(DATA_DIR, "conversations");
  const files = await readdir(dir).catch(() => []);
  const fromFiles = await Promise.all(
    files.filter((f) => f.endsWith(".json")).map(async (f) => JSON.parse(await readFile(join(dir, f), "utf8"))),
  );
  return usingDatabase() ? overlay(fromFiles, await listDocs("conversation"), (c) => c.id) : fromFiles;
}

export async function loadConversation(id) {
  if (usingDatabase()) {
    const doc = await getDoc("conversation", id);
    if (doc) return doc;
  }
  const path = join(DATA_DIR, "conversations", `${safe(id)}.json`);
  return JSON.parse(await readFile(path, "utf8"));
}

export async function saveRecap(recap) {
  if (usingDatabase()) {
    await putDoc("recap", recap.conversationId, recap);
    return null;
  }
  return writeJsonFile(join(DATA_DIR, "recaps"), recap.conversationId, recap);
}

const recapFile = (conversationId) => readJsonFile(join(DATA_DIR, "recaps", `${safe(conversationId)}.json`));
const medicationsFile = (conversationId) => readJsonFile(join(DATA_DIR, "medications", `${safe(conversationId)}.json`));

export async function loadRecap(conversationId) {
  return (usingDatabase() && (await getDoc("recap", conversationId))) || recapFile(conversationId);
}

export async function saveMedications(review) {
  if (usingDatabase()) return putDoc("medications", review.conversationId, review);
  await writeJsonFile(join(DATA_DIR, "medications"), review.conversationId, review);
}

export async function loadMedications(conversationId) {
  return (usingDatabase() && (await getDoc("medications", conversationId))) || medicationsFile(conversationId);
}

/** URL-safe key for a conversation id ("fixture:doctor-visit" -> "fixture_doctor-visit"). */
export const slugFor = (conversationId) => safe(conversationId);

/** Conversations with their recaps, newest recording first. */
export async function listVisits() {
  // With a database, all recaps and checks come in two queries, not two per visit.
  const byConversation = async (kind) => new Map((await listDocs(kind)).map((d) => [d.conversationId, d]));
  const [conversations, recaps, checks] = await Promise.all([
    listConversations(),
    usingDatabase() ? byConversation("recap") : null,
    usingDatabase() ? byConversation("medications") : null,
  ]);
  const visits = await Promise.all(
    conversations.map(async (c) => ({
      slug: slugFor(c.id),
      conversation: c,
      recap: recaps?.get(c.id) ?? (await recapFile(c.id)),
      medications: checks?.get(c.id) ?? (await medicationsFile(c.id)),
    })),
  );
  return visits.sort((a, b) => String(b.conversation.recordedAt).localeCompare(String(a.conversation.recordedAt)));
}

export async function getVisit(slug) {
  return (await listVisits()).find((v) => v.slug === slug) ?? null;
}

/** Returns true the first time a key is seen, false on repeats. */
export async function markDeliverySeen(key) {
  if (usingDatabase()) return insertIfAbsent("delivery", key, { at: new Date().toISOString() });
  const path = join(DATA_DIR, "seen-deliveries.json");
  await mkdir(DATA_DIR, { recursive: true });
  const seen = new Set(JSON.parse(await readFile(path, "utf8").catch(() => "[]")));
  if (seen.has(key)) return false;
  seen.add(key);
  await writeFile(path, JSON.stringify([...seen]));
  return true;
}
