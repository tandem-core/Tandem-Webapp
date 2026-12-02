import { getVisit } from "../../../../../../lib/store.mjs";
import { setFollowUpCompleted } from "../../../../../../lib/review.mjs";
import { sharedSourcesForRequest } from "../../../../../../lib/family-demo-config";
import { json, error, readJson } from "../../../../_lib/http.js";

// The scheduling-help action can complete a shared task; it cannot reopen it.
export async function POST(request, { params }) {
  const { slug } = await params;
  const visit = await getVisit(slug);
  if (!visit?.recap || !sharedSourcesForRequest(request).includes(visit.conversation.sourceId ?? visit.slug)) {
    return error(404, "not_found", "Shared visit not found");
  }
  const body = await readJson(request);
  if (typeof body?.itemId !== "string") return error(400, "bad_request", "Send itemId");
  try {
    return json({ item: await setFollowUpCompleted(visit.conversation.id, body.itemId, true) });
  } catch (err) {
    return error(400, "bad_request", err.message);
  }
}
