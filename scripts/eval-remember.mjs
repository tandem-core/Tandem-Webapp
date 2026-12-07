// Asks every question in fixtures/remember-questions.json through Remember,
// across all stored visits, and grades the results. Two Claude calls per
// question (route + answer). Run `npm run seed` and `npm run import-clips -- --recap` first.
//   npm run eval:remember
//   npm run eval:remember -- 3      only question #3 (1-based)
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { listVisits } from "../lib/store.mjs";
import { remember } from "../lib/remember.mjs";
import { gradeRemember } from "../lib/grade-remember.mjs";

const { today, questions } = JSON.parse(await readFile("fixtures/remember-questions.json", "utf8"));
const only = Number(process.argv[2]);
const selected = only ? [questions[only - 1]] : questions;
const visits = await listVisits();

const results = await Promise.all(
  selected.map(async (expected) => {
    try {
      const result = await remember(expected.q, visits, { today, helperName: "Lisa" });
      return { expected, result, checks: gradeRemember(result, expected) };
    } catch (err) {
      return { expected, error: err.message, checks: [{ name: "ran without error", pass: false, note: err.message }] };
    }
  }),
);

let passed = 0;
let total = 0;
let questionsPassed = 0;
for (const r of results) {
  const ok = r.checks.every((c) => c.pass);
  if (ok) questionsPassed++;
  console.log(`\n${ok ? "PASS" : "FAIL"}  ${r.expected.q}`);
  if (r.result) console.log(`      ${r.result.visit?.slug ?? "(no visit)"} · ${r.result.status} · ${r.result.clips.length} clip(s)\n      “${r.result.speech}”`);
  for (const c of r.checks) {
    total++;
    if (c.pass) passed++;
    else console.log(`      FAIL ${c.name}${c.note ? `  — ${c.note}` : ""}`);
  }
}
console.log(`\n${questionsPassed}/${results.length} questions fully correct; ${passed}/${total} checks passed`);
await mkdir("data/evals", { recursive: true });
const out = `data/evals/remember-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
await writeFile(out, JSON.stringify({ passed, total, results }, null, 2));
console.log(`Full results: ${out}`);
process.exitCode = passed === total ? 0 : 1;
