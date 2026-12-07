// npm run recap                     recap the doctor-visit fixture
// npm run recap -- pocket:rec_123   recap a conversation ingested from Pocket
import { conversationOnly } from "../lib/load.mjs";
import { processConversation } from "../lib/pipeline.mjs";
import { printRecap } from "../lib/print.mjs";

const conversation = await conversationOnly(process.argv[2]);
console.log(`Generating recap for ${conversation.id} (${conversation.segments.length} lines)...\n`);
const started = Date.now();
const { recap, medications } = await processConversation(conversation);
printRecap(recap, conversation);
console.log(`
${medications.medications.length} medication(s) checked. Saved in ${((Date.now() - started) / 1000).toFixed(1)}s`);
