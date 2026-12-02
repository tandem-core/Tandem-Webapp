import { getVisit } from "../../../../../lib/store.mjs";
import { setFollowUpCompleted } from "../../../../../lib/review.mjs";
import { json, error, readJson } from "../../../_lib/http.js";

export async function POST(request, { params }) {
  const { slug } = await params;
  const visit = await getVisit(slug);
  if (!visit?.recap) return error(404, "not_found", "Visit not found");
  const body = await readJson(request);
  if (typeof body?.itemId !== "string" || typeof body.completed !== "boolean") {
    return error(400, "bad_request", "Send itemId and completed");
  }
  try {
    return json({ item: await setFollowUpCompleted(visit.conversation.id, body.itemId, body.completed) });
  } catch (err) {
    return error(400, "bad_request", err.message);
  }
}
