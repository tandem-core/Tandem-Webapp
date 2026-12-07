// npm run meds -- clip:01_medication_shared_decision
// npm run meds -- all            every stored conversation
// Runs the medication check and saves it to data/medications/.
import { conversationOnly } from "../lib/load.mjs";
import { listConversations, saveMedications } from "../lib/store.mjs";
import { reviewMedications, needsReview } from "../lib/medications.mjs";

const ref = process.argv[2] ?? "doctor-visit";
const conversations = ref === "all" ? await listConversations() : [await conversationOnly(ref)];

for (const conversation of conversations) {
  const review = await reviewMedications(conversation);
  await saveMedications(review);
  console.log(`\n${conversation.id}: ${review.medications.length} medication(s)`);
  for (const m of review.medications) {
    const flag = needsReview(m) ? "CHECK" : "ok   ";
    const sug = m.suggestion ? ` -> ${m.suggestion.name} (${m.suggestion.basis})` : "";
    console.log(`  ${flag} ${m.spellings.join(" / ")} [${m.nameState}${sug}] ${m.role}`);
    for (const d of m.doseStatements) console.log(`        dose: "${d.text}" [${d.evidence}]${d.unclear ? " UNCLEAR" : ""}`);
    if (m.doseConflict) console.log(`        CONFLICT: ${m.doseConflictNote}`);
  }
}
