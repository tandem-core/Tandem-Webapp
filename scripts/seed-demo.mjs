// Resets the demo to a clean state: no help requests, no medication answers or
// care-team notes, no owner edits, recaps unreviewed. Visits themselves come
// from real recordings (`npm run import-clips -- --recap`).
//   npm run seed
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { listVisits, saveRecap, saveMedications } from "../lib/store.mjs";
import { resetAppState } from "../lib/db.mjs";

const visits = await listVisits();
if (!visits.length) {
  console.log("No visits yet. Import the recordings first: npm run import-clips -- --recap");
  process.exit(0);
}

for (const v of visits) {
  if (v.recap) {
    for (const section of ["followUps", "instructions", "unchanged", "openQuestions"]) {
      for (const item of v.recap[section] ?? []) {
        if (item.original) Object.assign(item, item.original);
        delete item.original;
        delete item.editedByOwner;
        delete item.hidden;
      }
    }
    delete v.recap.reviewedAt;
    await saveRecap(v.recap);
  }
  if (v.medications) {
    for (const m of v.medications.medications) {
      m.ownerAnswer = null;
      m.careTeamNote = null;
    }
    await saveMedications(v.medications);
  }
}

await resetAppState();
if (existsSync("data/seen-deliveries.json")) await rm("data/seen-deliveries.json");
console.log(`Reset ${visits.length} visit(s): help requests, medication answers and edits cleared. Start the app with: npm run dev`);
