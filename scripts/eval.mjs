// Scores the recap and Ask Tandem against a fixture's groundTruth.
//   npm run eval                    doctor-visit fixture
//   npm run eval -- other-fixture
// Each run calls Claude once for the recap plus once per Q&A probe.
import { mkdir, writeFile } from "node:fs/promises";
import { resolveConversation } from "../lib/load.mjs";
import { generateRecap } from "../lib/recap.mjs";
import { askConversation } from "../lib/ask.mjs";
import { gradeRecap, gradeAnswer } from "../lib/grade.mjs";
import { printRecap } from "../lib/print.mjs";

const { conversation, fixture } = await resolveConversation(process.argv[2] ?? "doctor-visit");
if (!fixture?.groundTruth) throw new Error("eval needs a fixture with groundTruth");
const truth = fixture.groundTruth;

const [recap, answers] = await Promise.all([
  generateRecap(conversation),
  Promise.all(truth.qaProbes.map((p) => askConversation(conversation, p.q))),
]);

let passed = 0;
let total = 0;
const report = (checks) => {
  for (const c of checks) {
    total++;
    if (c.pass) passed++;
    console.log(`  ${c.pass ? "PASS" : "FAIL"}  ${c.name}${!c.pass && c.note ? `  — ${c.note}` : ""}`);
  }
};

console.log("=== Recap ===\n");
printRecap(recap, conversation);
console.log("\nChecks:");
const recapChecks = gradeRecap(recap, truth);
report(recapChecks);

console.log("\n=== Ask Tandem ===");
const qa = truth.qaProbes.map((probe, i) => {
  const r = answers[i];
  console.log(`\nQ: ${probe.q}\nA: ${r.answer}  (${r.status}, cites ${JSON.stringify(r.evidence)})`);
  const checks = gradeAnswer(r, probe);
  report(checks);
  return { probe, result: r, checks };
});

console.log(`\n${passed}/${total} checks passed`);
await mkdir("data/evals", { recursive: true });
const out = `data/evals/${conversation.sourceId}-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
await writeFile(out, JSON.stringify({ recap, recapChecks, qa, passed, total }, null, 2));
console.log(`Full results: ${out}`);
process.exitCode = passed === total ? 0 : 1;
