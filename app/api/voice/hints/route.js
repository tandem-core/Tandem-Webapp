// GET /api/voice/hints: what a device needs to transcribe a question itself
// while the button is held (scripts/atom-bridge.mjs), so it matches what
// /api/voice/turn would do with the uploaded audio: the same model and the
// same medication names as key terms.
import { listVisits } from "../../../../lib/store.mjs";
import { medicationHints, questionModel } from "../../../../lib/transcribe.mjs";
import { json, options } from "../../_lib/http.js";

export const OPTIONS = options;

export async function GET() {
  return json({ model: questionModel(), keyterms: medicationHints(await listVisits()).slice(0, 50) });
}
