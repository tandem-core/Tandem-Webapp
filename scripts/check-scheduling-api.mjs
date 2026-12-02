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
let transport;
async function load(filename) {
  filename = resolve(filename);
  if (filename === resolve("app/api/audio/[slug]/route.js")) return { GET: async () => new Response("audio stream") };
  if (filename === resolve("app/api/audio/[slug]/clip/route.js")) return { GET: async () => new Response("audio clip") };
  const source = readFileSync(filename, "utf8");
  const imports = new Map();
  for (const match of source.matchAll(/from\s+["']([^"']+)["']/g)) {
    if (match[1] === "react") {
      imports.set("react", { useSyncExternalStore: (_subscribe, snapshot) => snapshot() });
      continue;
    }
    let target = resolve(dirname(filename), match[1]);
    if (!/\.(mjs|js|ts)$/.test(target)) target += ".ts";
    imports.set(match[1], target.endsWith(".mjs") ? await import(pathToFileURL(target)) : await load(target));
  }
  const exports = {};
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
    { exports, require: (id) => imports.get(id), Response, URL, process, fetch: (...args) => transport(...args), window: { dispatchEvent() {} }, Event: class { constructor(type) { this.type = type; } } }, { filename });
  return exports;
}
try {
  const read = await load("app/api/scheduling-help/route.js");
  const create = await load("app/api/visits/[slug]/requests/route.js");
  const cancel = await load("app/api/visits/[slug]/requests/[requestId]/route.js");
  const respond = await load("app/api/family/visits/[slug]/requests/[requestId]/route.js");
  const ownerHome = await load("app/api/home/route.js");
  const familyVisits = await load("app/api/family/visits/route.js");
  const { listRequests } = await import("../lib/db.mjs");
  const { setFollowUpCompleted } = await import("../lib/review.mjs");
  const conversationId = "test:scheduling-shared";
  const slug = store.slugFor(conversationId);
  await store.saveConversation({ id: conversationId, sourceId: "01_medication_shared_decision", title: "Shared scheduling visit", recordedAt: "2026-12-02T00:00:00Z", segments: [{ idx: 0, start: 0, end: 1, text: "Original recording" }] });
  await store.saveRecap({ conversationId, headline: "Scheduling recap", followUps: [
    { id: "followUp-1", title: "Book a follow-up", detail: "Call the office", status: "to_do", evidence: [] },
    { id: "followUp-2", title: "Book another appointment", detail: "Call the clinic", status: "to_do", evidence: [] },
    { id: "followUp-3", title: "Check a medicine", detail: "Ask the care team", status: "to_do", evidence: [0] },
    { id: "followUp-4", title: "Book a separate visit", detail: "Call the office", status: "to_do", evidence: [] },
    { id: "hidden", title: "Hidden", hidden: true, status: "to_do", evidence: [] },
  ] });
  await store.saveMedications({ conversationId, medications: [{ id: "med-1", heardAs: "unclear", nameState: "suggested", suggestion: { name: "Possible name" }, evidence: [0], doseStatements: [] }] });
  let failWrites = false;
  let cookie = "";
  const context = (slug, requestId) => ({ params: Promise.resolve({ slug, requestId }) });
  transport = async (path, options = {}) => {
    const request = new Request(`http://localhost${path}`, { ...options, headers: { ...options.headers, cookie } });
    if (failWrites && options.method === "POST") return Response.json({ error: { message: "Simulated save failure" } }, { status: 503 });
    const pathname = new URL(request.url).pathname;
    if (pathname === "/api/scheduling-help") return read.GET(request);
    let match = pathname.match(/^\/api\/visits\/([^/]+)\/requests(?:\/([^/]+))?$/);
    if (match) return (match[2] ? cancel : create).POST(request, context(decodeURIComponent(match[1]), match[2]));
    match = pathname.match(/^\/api\/family\/visits\/([^/]+)\/requests\/([^/]+)$/);
    if (match) return respond.POST(request, context(decodeURIComponent(match[1]), match[2]));
    throw new Error(`Unexpected API path ${path}`);
  };
  // Independent client caches stand in for Helen's and Jessica's devices.
  const helen = await load("lib/scheduling-help.ts");
  const jessica = await load("lib/scheduling-help.ts");
  const state = (client, audience) => client.useSchedulingHelpState(audience).requests;
  const first = { id: `${conversationId}/followUp-1`, visitSlug: slug, itemId: "followUp-1" };
  const second = { id: `${conversationId}/followUp-2`, visitSlug: slug, itemId: "followUp-2" };
  await helen.refreshSchedulingHelp("owner");
  assert.equal(state(helen, "owner").length, 0, "No phantom requests are seeded from browser storage");
  await Promise.all([helen.requestSchedulingHelp(first), helen.requestSchedulingHelp(first)]);
  assert.equal((await listRequests()).length, 1, "Concurrent duplicate requests save just one request");
  await jessica.refreshSchedulingHelp("family");
  assert.equal(state(jessica, "family")[0].status, "requested", "A fresh device reads Helen's request");
  const firstRequest = state(jessica, "family")[0];
  const earlyDone = await transport(`/api/family/visits/${slug}/requests/${firstRequest.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "done" }) });
  assert.equal(earlyDone.status, 409, "The helper must accept before completing");
  await jessica.updateSchedulingHelp(first, "helping");
  await helen.refreshSchedulingHelp("owner");
  assert.equal(state(helen, "owner")[0].status, "helping");
  failWrites = true;
  await assert.rejects(() => jessica.completeSchedulingHelp(first), /Simulated save failure/);
  assert.equal((await listRequests())[0].status, "accepted");
  assert.equal((await store.loadRecap(conversationId)).followUps[0].status, "to_do", "Failed writes do not complete the checkbox");
  failWrites = false;
  await jessica.completeSchedulingHelp(first);
  await helen.refreshSchedulingHelp("owner");
  assert.equal(state(helen, "owner")[0].status, "handled");
  assert.equal((await store.loadRecap(conversationId)).followUps[0].status, "done");
  const persisted = JSON.parse(readFileSync(join(directory, "app.json"), "utf8"));
  assert.equal(persisted.requests.find((request) => request.id === firstRequest.id).status, "done");
  assert.equal(persisted.completedFollowUps[conversationId]["followUp-1"], true, "Request and task completion share one atomic persisted record");
  const ownerTasks = await (await ownerHome.GET(new Request("http://localhost/api/home?include=action-items"))).json();
  const familyTasks = await (await familyVisits.GET(new Request("http://localhost/api/family/visits?include=action-items"))).json();
  assert.equal(ownerTasks.actionItems.find((task) => task.id === first.id).completed, true);
  assert.equal(familyTasks.sharedActionItems.find((task) => task.id === first.id).completed, true);
  const familyHome = await (await familyVisits.GET(new Request("http://localhost/api/family/visits?include=home"))).json();
  assert.equal(familyHome.sharedActionItems.find((task) => task.id === first.id).completed, true, "Family Home also receives completion after Jessica marks handled");
  await jessica.completeSchedulingHelp(first);
  assert.equal((await listRequests()).length, 1, "Retrying handled is idempotent");
  await assert.rejects(() => helen.requestSchedulingHelp(first), /already completed/);
  await setFollowUpCompleted(conversationId, "followUp-1", false);
  const reopened = await (await ownerHome.GET(new Request("http://localhost/api/home?include=action-items"))).json();
  assert.equal(reopened.actionItems.find((task) => task.id === first.id).completed, false);
  assert.equal(reopened.visits[0].todoCount, 4, "Reopening overrides a previous handled request in visit counts too");
  await helen.requestSchedulingHelp(first);
  assert.equal((await listRequests()).length, 2);
  assert.equal(state(helen, "owner").find((request) => request.taskId === first.id).status, "requested", "The latest request wins over an older handled request");
  await helen.cancelSchedulingHelp(first);
  await jessica.refreshSchedulingHelp("family");
  assert.ok(!state(jessica, "family").some((request) => request.taskId === first.id));
  await helen.requestSchedulingHelp(second);
  await jessica.updateSchedulingHelp(second, "helping");
  const accepted = state(jessica, "family").find((request) => request.taskId === second.id);
  await helen.cancelSchedulingHelp(second);
  const lateDone = await transport(`/api/family/visits/${slug}/requests/${accepted.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "done" }) });
  assert.equal(lateDone.status, 409, "A cancelled request cannot later be marked handled");
  assert.equal((await store.loadRecap(conversationId)).followUps[1].status, "to_do");
  await assert.rejects(() => helen.requestSchedulingHelp(`${conversationId}/hidden`), /not found/);
  await assert.rejects(() => helen.requestSchedulingHelp(`${conversationId}/followUp-3`), /Check the medication/);
  await helen.requestSchedulingHelp(second);
  await jessica.refreshSchedulingHelp("family");
  const visible = state(jessica, "family").find((request) => request.taskId === second.id);
  const david = await transport(`/api/visits/${slug}/requests`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ itemId: "followUp-4", helperId: "david" }) });
  assert.equal(david.status, 200);
  await assert.rejects(() => helen.requestSchedulingHelp(`${conversationId}/followUp-4`), /Another family member/);
  const davidRequest = (await listRequests()).find((request) => request.helperId === "david");
  const wrongHelper = await transport(`/api/family/visits/${slug}/requests/${davidRequest.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "accepted" }) });
  assert.equal(wrongHelper.status, 404, "Jessica cannot respond to another helper's request");
  cookie = `tandem-demo-family-shares=${encodeURIComponent("[]")}`;
  await jessica.refreshSchedulingHelp("family");
  assert.equal(state(jessica, "family").length, 0, "Revoked shares hide their requests");
  const forbidden = await transport(`/api/family/visits/${slug}/requests/${visible.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: "accepted" }) });
  assert.equal(forbidden.status, 404);
  await assert.rejects(() => helen.requestSchedulingHelp(first), /Share this visit/);
  console.log("Scheduling API checks passed: independent clients, duplicate prevention, acceptance, cancellation, atomic completion, retries, reopening, medication checks, and share revocation.");
} finally {
  await rm(directory, { recursive: true, force: true });
}
