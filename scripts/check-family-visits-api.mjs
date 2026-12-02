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
  const { answerMedicationName } = await import("../lib/medication-answers.mjs");
  const seed = async (sourceId, title) => {
    const id = `test:${sourceId}`;
    const slug = store.slugFor(id);
    await store.saveConversation({ id, sourceId, title, recordedAt: "2026-12-02T00:00:00Z", segments: [{ idx: 0, start: 0, end: 2, text: `Private transcript: ${title}` }] });
    await store.saveRecap({ conversationId: id, headline: `Private recap: ${title}`, followUps: [] });
    return { id, slug };
  };
  const shared = await seed("01_medication_shared_decision", "Shared visit");
  const hidden = await seed("private-new-visit", "New unshared visit");
  await store.saveMedications({ conversationId: shared.id, medications: [{ id: "med-1", heardAs: "unclear", nameState: "suggested", suggestion: { name: "Saved medicine name" }, doseStatements: [], evidence: [0], ownerAnswer: null }] });
  const req = (sources) => new Request("http://localhost/api/family/visits", sources === undefined ? {} : { headers: { cookie: `tandem-demo-family-shares=${encodeURIComponent(JSON.stringify(sources))}` } });
  const read = async (sources) => (await family.GET(req(sources))).json();
  let data = await read();
  assert.equal(data.sharedVisits.length, 1);
  assert.equal(data.sharedVisits[0].conversation.title, "Shared visit");
  assert.equal(data.requestableVisits[0].title, "New unshared visit");
  assert.deepEqual(Object.keys(data.requestableVisits[0]).sort(), ["recordedAt", "sourceId", "title"]);
  assert.ok(!JSON.stringify(data).includes("Private transcript: New unshared visit"));
  assert.ok(!JSON.stringify(data).includes("Private recap: New unshared visit"));
  assert.ok(data.sharedVisits[0].audioUrl.startsWith("/api/family/visits/"));
  const context = (slug) => ({ params: Promise.resolve({ slug }) });
  assert.equal((await audio.GET(req(), context(hidden.slug))).status, 404);
  assert.equal((await audio.GET(req(), context(shared.slug))).status, 200);
  assert.equal((await audio.GET(req([]), context(shared.slug))).status, 404);
  assert.equal((await read([])).sharedVisits.length, 0);
  data = await read(["private-new-visit"]);
  assert.equal(data.sharedVisits.length, 1);
  assert.equal(data.sharedVisits[0].slug, hidden.slug, "Approval allows a newly recorded backend visit to appear");
  assert.equal((await audio.GET(req(["private-new-visit"]), context(hidden.slug))).status, 200);
  await answerMedicationName(shared.id, "med-1", "yes");
  assert.ok((await read()).sharedVisits[0].summary.includes("Saved medicine name"));
  const malformed = new Request("http://localhost/api/family/visits", { headers: { cookie: "tandem-demo-family-shares=broken" } });
  assert.equal((await (await family.GET(malformed)).json()).sharedVisits.length, 1);
  console.log("Family Visits API checks passed: share filtering, metadata-only unshared visits, scoped audio, approvals, empty shares, and updated recaps.");
} finally {
  await rm(directory, { recursive: true, force: true });
}
