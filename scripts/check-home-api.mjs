// Run actual route handlers against an isolated store, without starting a server.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import vm from "node:vm";
import ts from "typescript";

const directory = await mkdtemp(join(tmpdir(), "tandem-todos-"));
process.env.TANDEM_DATA_DIR = directory;
const store = await import("../lib/store.mjs");
async function load(filename) {
  filename = resolve(filename);
  const source = readFileSync(filename, "utf8");
  const imports = new Map();
  for (const match of source.matchAll(/from\s+["']([^"']+)["']/g)) {
    const target = resolve(dirname(filename), match[1]);
    imports.set(match[1], target.endsWith(".mjs") ? await import(pathToFileURL(target)) : await load(target));
  }
  const exports = {};
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    { exports, require: (id) => imports.get(id), Response, URL, process }, { filename });
  return exports;
}
const request = (path, body) => new Request(`http://localhost${path}`, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
try {
  const home = await load("app/api/home/route.js");
  const todos = await load("app/api/visits/[slug]/todos/route.js");
  const medications = await load("app/api/visits/[slug]/medications/[medId]/route.js");
  const id = "test:home-latest";
  const slug = store.slugFor(id);
  await store.saveConversation({ id, sourceId: "home-latest", title: "Latest visit", recordedAt: "2026-12-02T00:00:00Z", segments: [{ idx: 0, start: 0, end: 2, text: "Original medicine wording" }] });
  await store.saveRecap({ conversationId: id, headline: "You discussed the medicine (the one that sounded like 'unclear').", followUps: [{ id: "followUp-1", title: "Call the office", detail: "Ask for the next visit", status: "to_do", dueBy: null, when: "Next week" }] });
  await store.saveMedications({ conversationId: id, medications: [{ id: "med-1", heardAs: "unclear", spellings: ["unclear"], nameState: "suggested", suggestion: { name: "Confirmed medicine" }, doseStatements: [], evidence: [0], ownerAnswer: null }] });
  const older = "test:home-older";
  await store.saveConversation({ id: older, title: "Older visit", recordedAt: "2026-12-01T00:00:00Z", segments: [] });
  await store.saveRecap({ conversationId: older, headline: "An older recap", followUps: [{ id: "followUp-1", title: "Older task", detail: "An earlier follow-up", status: "to_do", dueBy: null, when: null }] });
  const read = async () => (await home.GET(request("/api/home?include=home"))).json();
  let data = await read();
  assert.equal(data.homeVisits.length, 2, "Home includes newly stored visits");
  assert.equal(data.homeVisits[0].conversation.id, id, "Latest visit stays first");
  assert.equal(data.actionItems.length, 2, "One Home response supplies the checklist and previews");
  const latestTasks = data.actionItems.filter((item) => item.visitHref === `/demo/visits#visit-${data.homeVisits[0].conversation.sourceId}`);
  assert.equal(latestTasks.length, 1, "Home's existing checklist remains limited to the latest visit");
  assert.equal(latestTasks[0].title, "Call the office");
  assert.ok(data.homeVisits[1].conversation.sourceId, "Visits without source IDs receive usable link anchors");
  const params = { params: Promise.resolve({ slug }) };
  assert.equal((await todos.POST(request("/", { itemId: "followUp-1", completed: true }), params)).status, 200);
  data = await read();
  assert.equal(data.actionItems.find((task) => task.visitSlug === slug).completed, true);
  const todosData = await (await home.GET(request("/api/home?include=action-items"))).json();
  assert.equal(todosData.actionItems.find((task) => task.visitSlug === slug).completed, true, "Action items reads the same completion saved from Home");
  await todos.POST(request("/", { itemId: "followUp-1", completed: false }), params);
  assert.equal((await read()).actionItems.find((task) => task.visitSlug === slug).completed, false);
  await medications.POST(request("/", { answer: "yes" }), { params: Promise.resolve({ slug, medId: "med-1" }) });
  data = await read();
  assert.ok(data.homeVisits[0].summary.includes("you identified as Confirmed medicine"), "Preview, Read aloud, and sharing receive the updated medicine description");
  assert.equal((await store.loadConversation(id)).segments[0].text, "Original medicine wording");
  const plain = await (await home.GET(request("/api/home"))).json();
  assert.equal(plain.homeVisits, undefined);
  assert.equal(plain.actionItems, undefined);
  console.log("Home API checks passed: one read, latest-visit checklist, new visits, shared completion, updated previews, and unchanged default response.");
} finally {
  await rm(directory, { recursive: true, force: true });
}
