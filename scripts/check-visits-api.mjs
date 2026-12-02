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
  const medications = await load("app/api/visits/[slug]/medications/[medId]/route.js");
  const { medicationGuidance } = await import("../lib/medications.mjs");
  const { describeMedicationNames } = await import("../lib/medication-descriptions.mjs");
  const { prescriptionEntries } = await load("lib/prescription-entries.ts");
  const { matchesPrescription } = await load("lib/prescription-search.ts");
  const id = "test:medicine-check";
  const slug = store.slugFor(id);
  await store.saveConversation({ id, sourceId: "test-medicine", title: "New medicine visit", recordedAt: "2026-12-01T00:00:00Z", segments: [{ idx: 0, start: 1, end: 3, text: "Original unclear wording" }] });
  await store.saveRecap({ conversationId: id, headline: "A saved recap", followUps: [], instructions: [], unchanged: [], openQuestions: [] });
  await store.saveMedications({ conversationId: id, medications: [
    { id: "med-1", heardAs: "unclear name", spellings: ["unclear name"], role: "changed", kind: "specific", rxnorm: null, nameState: "suggested", suggestion: { name: "Suggested name" }, evidence: [0], doseStatements: [{ text: "15 milligram daily for two weeks", unclear: false, evidence: [0] }], ownerAnswer: null },
    { id: "med-2", heardAs: "unknown", spellings: ["unknown"], role: "existing", kind: "specific", rxnorm: null, nameState: "unidentified", suggestion: null, evidence: [0], doseStatements: [], ownerAnswer: null },
  ] });
  const read = async () => (await (await home.GET(request("/api/home?include=visit-details"))).json()).visitDetails[0];
  const params = (medId) => ({ params: Promise.resolve({ slug, medId }) });
  const save = (medId, body) => medications.POST(request("/", body), params(medId));
  const pending = (visit) => visit.medications.filter((med) => !med.nameResolved);
  let visit = await read();
  assert.equal(visit.conversation.title, "New medicine visit");
  assert.equal(visit.summary, "A saved recap");
  assert.equal(pending(visit).length, 2);
  const savedConfirmation = await save("med-1", { answer: "yes" });
  assert.equal(savedConfirmation.status, 200);
  const confirmation = await savedConfirmation.json();
  assert.ok(confirmation.summary.includes("Suggested name"), "The save response immediately supplies the updated description");
  visit = await read();
  assert.equal(pending(visit).length, 1, "Confirmed names stay out of review after reloading from the API");
  assert.equal(visit.medications[0].ownerAnswer.answer, "yes");
  assert.equal(visit.summary, confirmation.summary, "The updated description survives a fresh API read");
  assert.equal(prescriptionEntries([visit])[0].medicine.ownerAnswer.answer, "yes", "Prescriptions reads the same confirmed medicine as Visits");
  assert.equal(visit.medications[0].doseStatements[0].text, "15 milligram daily for two weeks", "Dosing quotes stay untouched");
  assert.equal((await save("med-1", { answer: "unsure" })).status, 200);
  assert.equal(pending(await read()).length, 2, "Unsure names remain available for review");
  assert.equal((await save("med-2", { correctedName: "Owner supplied name" })).status, 200);
  visit = await read();
  assert.equal(visit.medications[1].nameResolved, true);
  assert.equal(visit.medications[1].ownerAnswer.name, "Owner supplied name");
  assert.ok(visit.summary.includes("Owner supplied name"));
  assert.ok(matchesPrescription(visit.medications[1], "Owner supplied"), "Prescription search includes a corrected name");
  assert.equal(visit.medications[1].heardAs, "unknown", "Original transcript wording is preserved");
  assert.equal(visit.conversation.segments[0].text, "Original unclear wording");
  const review = await store.loadMedications(id);
  assert.ok(medicationGuidance(review).includes("Owner supplied name"), "The shared backend also reads the correction");
  const single = { ...review.medications[0], ownerAnswer: { answer: "yes" } };
  const headline = "You discussed the medicine (the one that sounded like 'unclear name') at 15 mg daily.";
  const described = describeMedicationNames(headline, [single]);
  assert.ok(described.includes("you identified as Suggested name"));
  assert.ok(described.includes("15 mg daily"));
  assert.equal(headline, "You discussed the medicine (the one that sounded like 'unclear name') at 15 mg daily.");
  assert.ok(!describeMedicationNames("Tandem could not verify the medicine’s name.", [single]).includes("could not verify"), "Resolved name uncertainty is removed from the derived description");
  assert.equal((await store.loadRecap(id)).headline, "A saved recap", "The source recap is not overwritten");
  assert.equal((await save("med-2", { correctedName: " " })).status, 400);
  assert.equal((await save("missing", { answer: "yes" })).status, 400);
  assert.equal((await save("med-1", { answer: "invalid" })).status, 400);
  assert.equal((await (await home.GET(request("/api/home"))).json()).visitDetails, undefined, "The default phone response is unchanged");
  console.log("Visits API checks passed: one page read, saved confirmation, correction, unsure response, validation, and unchanged transcript/default response.");
} finally {
  await rm(directory, { recursive: true, force: true });
}
