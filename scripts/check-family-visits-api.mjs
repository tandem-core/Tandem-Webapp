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
  if (filename === resolve("app/api/audio/[slug]/route.js")) return { GET: async () => new Response("audio stream") };
  if (filename === resolve("app/api/audio/[slug]/clip/route.js")) return { GET: async () => new Response("audio clip") };
  const source = readFileSync(filename, "utf8");
  const imports = new Map();
  for (const match of source.matchAll(/from\s+["']([^"']+)["']/g)) {
    let target = resolve(dirname(filename), match[1]);
    if (!/\.(mjs|js|ts)$/.test(target)) target += ".ts";
    imports.set(match[1], target.endsWith(".mjs") ? await import(pathToFileURL(target)) : await load(target));
  }
  const exports = {};
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    { exports, require: (id) => imports.get(id), Response, URL, process }, { filename });
  return exports;
}
try {
  const family = await load("app/api/family/visits/route.js");
  const audio = await load("app/api/family/visits/[slug]/audio/route.js");
  const clip = await load("app/api/family/visits/[slug]/clip/route.js");
  const todos = await load("app/api/visits/[slug]/todos/route.js");
  const familyTodos = await load("app/api/family/visits/[slug]/todos/route.js");
  const { answerMedicationName, correctMedicationName } = await import("../lib/medication-answers.mjs");
  const { prescriptionEntries } = await load("lib/prescription-entries.ts");
  const seed = async (sourceId, title) => {
    const id = `test:${sourceId}`;
    const slug = store.slugFor(id);
    await store.saveConversation({ id, sourceId, title, recordedAt: "2026-12-02T00:00:00Z", segments: [{ idx: 0, start: 0, end: 2, text: `Private transcript: ${title}` }] });
    await store.saveRecap({ conversationId: id, headline: `Private recap: ${title}`, followUps: [
      { id: "followUp-1", title: `Private task: ${title}`, detail: "Call the office", when: "Next week", dueBy: null, status: "to_do" },
      { id: "hidden-followUp", title: "Hidden follow-up", hidden: true, status: "to_do" },
    ] });
    return { id, slug };
  };
  const shared = await seed("01_medication_shared_decision", "Shared visit");
  const hidden = await seed("private-new-visit", "New unshared visit");
  await store.saveMedications({ conversationId: shared.id, medications: [{ id: "med-1", heardAs: "unclear", role: "existing", kind: "specific", nameState: "suggested", suggestion: { name: "Saved medicine name" }, doseStatements: [{ text: "Original recorded amount", unclear: false, evidence: [0] }], evidence: [0], ownerAnswer: null }] });
  await store.saveMedications({ conversationId: hidden.id, medications: [{ id: "med-1", heardAs: "Private unshared medication", role: "started", kind: "specific", nameState: "clear", suggestion: null, doseStatements: [], evidence: [0], ownerAnswer: null }] });
  const req = (sources) => new Request("http://localhost/api/family/visits", sources === undefined ? {} : { headers: { cookie: `tandem-demo-family-shares=${encodeURIComponent(JSON.stringify(sources))}` } });
  const read = async (sources) => (await family.GET(req(sources))).json();
  const readMedications = async (sources) => {
    const original = req(sources);
    return (await family.GET(new Request(`${original.url}?include=medications`, { headers: original.headers }))).json();
  };
  const readActionItems = async (sources) => {
    const original = req(sources);
    return (await family.GET(new Request(`${original.url}?include=action-items`, { headers: original.headers }))).json();
  };
  const readHome = async (sources) => {
    const original = req(sources);
    return (await family.GET(new Request(`${original.url}?include=home`, { headers: original.headers }))).json();
  };
  let data = await read();
  assert.equal(data.sharedVisits.length, 1);
  assert.equal(data.sharedVisits[0].conversation.title, "Shared visit");
  assert.equal(data.requestableVisits[0].title, "New unshared visit");
  assert.deepEqual(Object.keys(data.requestableVisits[0]).sort(), ["recordedAt", "sourceId", "title"]);
  assert.ok(!JSON.stringify(data).includes("Private transcript: New unshared visit"));
  assert.ok(!JSON.stringify(data).includes("Private recap: New unshared visit"));
  assert.ok(data.sharedVisits[0].audioUrl.startsWith("/api/family/visits/"));
  assert.equal(data.sharedVisits[0].medications, undefined, "The existing Visits response keeps its original shape");
  assert.equal(data.sharedActionItems, undefined);
  let actionItems = await readActionItems();
  assert.equal(actionItems.sharedActionItems.length, 1, "Family action items includes only visible tasks from shared visits");
  assert.equal(actionItems.sharedActionItems[0].visitHref, "/family-demo/visits#visit-01_medication_shared_decision");
  assert.equal(actionItems.sharedActionItems[0].completed, false);
  assert.ok(!JSON.stringify(actionItems).includes("Private task: New unshared visit"));
  assert.ok(!JSON.stringify(actionItems).includes("Hidden follow-up"));
  assert.equal(actionItems.sharedVisits[0].conversation.segments, undefined, "The checklist does not need transcript data");
  const completionRequest = (completed) => new Request("http://localhost/api/visits/todos", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ itemId: "followUp-1", completed }) });
  await todos.POST(completionRequest(true), { params: Promise.resolve({ slug: shared.slug }) });
  assert.equal((await readActionItems()).sharedActionItems[0].completed, true, "Family reads completion saved by Helen");
  await todos.POST(completionRequest(false), { params: Promise.resolve({ slug: shared.slug }) });
  assert.equal((await readActionItems()).sharedActionItems[0].completed, false, "Reopening a task is reflected in the family view");
  const familyCompletion = (sources) => {
    const original = req(sources);
    return new Request(original.url, { method: "POST", headers: { ...Object.fromEntries(original.headers), "Content-Type": "application/json" }, body: JSON.stringify({ itemId: "followUp-1" }) });
  };
  assert.equal((await familyTodos.POST(familyCompletion(), { params: Promise.resolve({ slug: shared.slug }) })).status, 200);
  assert.equal((await store.loadRecap(shared.id)).followUps[0].status, "done", "Marking scheduling handled completes Helen's actual saved task");
  assert.equal((await readActionItems()).sharedActionItems[0].completed, true);
  assert.equal((await familyTodos.POST(familyCompletion(), { params: Promise.resolve({ slug: shared.slug }) })).status, 200, "Completion is idempotent");
  assert.equal((await familyTodos.POST(familyCompletion([]), { params: Promise.resolve({ slug: shared.slug }) })).status, 404, "A revoked share cannot complete tasks");
  assert.equal((await familyTodos.POST(familyCompletion(), { params: Promise.resolve({ slug: hidden.slug }) })).status, 404, "Unshared tasks cannot be completed");
  assert.equal((await store.loadRecap(hidden.id)).followUps[0].status, "to_do");
  assert.equal((await readActionItems([])).sharedActionItems.length, 0, "Removing share access hides the visit's tasks");
  actionItems = await readActionItems(["private-new-visit"]);
  assert.equal(actionItems.sharedActionItems.length, 1);
  assert.equal(actionItems.sharedActionItems[0].title, "Private task: New unshared visit", "Newly approved visits contribute their tasks");
  let prescriptions = await readMedications();
  assert.equal(prescriptionEntries(prescriptions.sharedVisits).length, 1);
  assert.ok(!JSON.stringify(prescriptions).includes("Private unshared medication"));
  const context = (slug) => ({ params: Promise.resolve({ slug }) });
  assert.equal((await audio.GET(req(), context(hidden.slug))).status, 404);
  assert.equal((await audio.GET(req(), context(shared.slug))).status, 200);
  assert.equal((await audio.GET(req([]), context(shared.slug))).status, 404);
  assert.equal((await clip.GET(req(), context(shared.slug))).status, 200);
  assert.equal((await clip.GET(req(), context(hidden.slug))).status, 404);
  assert.equal((await clip.GET(req([]), context(shared.slug))).status, 404);
  assert.equal((await readMedications([])).sharedVisits.length, 0, "Removing access also hides the prescriptions");
  assert.equal((await read([])).sharedVisits.length, 0);
  data = await read(["private-new-visit"]);
  assert.equal(data.sharedVisits.length, 1);
  assert.equal(data.sharedVisits[0].slug, hidden.slug, "Approval allows a newly recorded backend visit to appear");
  assert.equal((await audio.GET(req(["private-new-visit"]), context(hidden.slug))).status, 200);
  await answerMedicationName(shared.id, "med-1", "yes");
  assert.ok((await read()).sharedVisits[0].summary.includes("Saved medicine name"));
  prescriptions = await readMedications();
  assert.equal(prescriptions.sharedVisits[0].medications[0].nameResolved, true);
  assert.equal(prescriptions.sharedVisits[0].medications[0].displayName, "Saved medicine name");
  await correctMedicationName(shared.id, "med-1", "Corrected medicine name");
  prescriptions = await readMedications();
  assert.equal(prescriptions.sharedVisits[0].medications[0].displayName, "Corrected medicine name", "Family prescriptions reads Helen's saved correction");
  assert.equal(prescriptions.sharedVisits[0].medications[0].doseStatements[0].text, "Original recorded amount");
  const malformed = new Request("http://localhost/api/family/visits", { headers: { cookie: "tandem-demo-family-shares=broken" } });
  assert.equal((await (await family.GET(malformed)).json()).sharedVisits.length, 1);
  const older = await seed("02_methotrexate_full_consultation", "Older shared visit");
  await store.saveConversation({ ...(await store.loadConversation(older.id)), recordedAt: "2026-12-01T00:00:00Z" });
  const familyHome = await readHome();
  assert.equal(familyHome.sharedVisits.length, 2, "Family Home loads the backend's shared visits");
  assert.equal(familyHome.sharedVisits[0].conversation.id, shared.id, "Newest shared visit stays first");
  assert.equal(familyHome.sharedVisits[0].conversation.segments, undefined, "Home loads metadata rather than transcripts");
  assert.ok(!JSON.stringify(familyHome).includes("Private task: New unshared visit"));
  const latestTasks = familyHome.sharedActionItems.filter((task) => task.visitHref === `/family-demo/visits#visit-${familyHome.sharedVisits[0].conversation.sourceId}`);
  assert.equal(latestTasks.length, 1, "The existing Home checklist can select just the latest visit");
  assert.equal(latestTasks[0].completed, true, "Home receives the same saved completion state as Family Action items");
  const revokedHome = await readHome(["02_methotrexate_full_consultation"]);
  assert.equal(revokedHome.sharedVisits.length, 1);
  assert.ok(!revokedHome.sharedActionItems.some((task) => task.visitSlug === shared.slug), "Revoked access removes a visit's Home tasks too");
  assert.equal((await readHome([])).sharedVisits.length, 0);
  assert.equal((await readHome([])).sharedActionItems.length, 0);
  console.log("Family API checks passed: scoped visits, prescriptions and action items, parent completion/reopening, access removal, audio/clips, approvals, and saved names.");
} finally {
  await rm(directory, { recursive: true, force: true });
}
