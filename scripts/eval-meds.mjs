// Runs the medication check on the imported test clips and grades it against
// fixtures/medication-expectations.json. One Claude call per clip.
//   npm run eval:meds              grade a fresh run; the app's saved data is untouched
//   npm run eval:meds -- --save    also replace data/medications/ with this run
//
// Without --save, the app keeps the check its recaps were written from, along
// with the owner's answers and care-team notes. --save discards those, and the
// recaps may then disagree with the check until they're regenerated.
// Each run's results go to data/evals/meds-<timestamp>.json.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { loadConversation, saveMedications } from "../lib/store.mjs";
import { reviewMedications } from "../lib/medications.mjs";
import { gradeMedications } from "../lib/grade-meds.mjs";

const { clips } = JSON.parse(await readFile("fixtures/medication-expectations.json", "utf8"));
const save = process.argv.includes("--save");
let passed = 0;
let total = 0;

const results = await Promise.all(
  Object.entries(clips).map(async ([id, expected]) => {
    const conversation = await loadConversation(id).catch(() => null);
    if (!conversation) return { id, missing: true };
    const review = await reviewMedications(conversation);
    if (save) await saveMedications(review);
    return { id, review, checks: gradeMedications(review, conversation, expected) };
  }),
);

for (const r of results) {
  console.log(`\n${r.id}`);
  if (r.missing) {
    console.log("  not imported; run npm run import-clips");
    continue;
  }
  for (const c of r.checks) {
    total++;
    if (c.pass) passed++;
    console.log(`  ${c.pass ? "PASS" : "FAIL"}  ${c.name}${!c.pass && c.note ? `  — ${c.note}` : ""}`);
  }
}
console.log(`\n${passed}/${total} checks passed`);
await mkdir("data/evals", { recursive: true });
const out = `data/evals/meds-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
await writeFile(out, JSON.stringify({ passed, total, results }, null, 2));
console.log(`Full results: ${out}`);
console.log(save ? "Saved this run to data/medications/ (owner answers cleared)." : "App data unchanged (pass --save to replace it).");
process.exitCode = passed === total ? 0 : 1;
