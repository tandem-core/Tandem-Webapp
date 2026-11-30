// npm run ask -- "Did the doctor change my medication?"
// npm run ask -- pocket:rec_123 "When is my next appointment?"
import { conversationOnly } from "../lib/load.mjs";
import { askConversation } from "../lib/ask.mjs";
import { loadMedications } from "../lib/store.mjs";

const args = process.argv.slice(2);
const ref = args.length > 1 ? args[0] : undefined;
const question = args.length > 1 ? args.slice(1).join(" ") : args[0];
if (!question) {
  console.error('Usage: npm run ask -- [conversation] "question"');
  process.exit(1);
}

const conversation = await conversationOnly(ref);
const r = await askConversation(conversation, question, { medications: await loadMedications(conversation.id) });
console.log(`\n${r.answer}\n`);
console.log(`(${r.status})`);
for (const q of r.quotes) console.log(`  [${q.idx}] ${q.speaker}: "${q.text}"`);
if (r.followUpQuestion) console.log(`\nYou could ask the clinic: ${r.followUpQuestion}`);
