import { getVisit } from "../../../../../../../lib/store.mjs";
import { getRequestById, updateRequestStatus } from "../../../../../../../lib/db.mjs";
import { sharedSourcesForRequest } from "../../../../../../../lib/family-demo-config";
import { json, error, readJson } from "../../../../../_lib/http.js";

export async function POST(request, { params }) {
  const { slug, requestId } = await params;
  const [visit, help] = await Promise.all([getVisit(slug), getRequestById(requestId)]);
  if (!visit?.recap || !help || help.conversationId !== visit.conversation.id || help.helperId !== "lisa" ||
      !visit.recap.followUps?.some((item) => item.id === help.followUpId && !item.hidden) ||
      !sharedSourcesForRequest(request).includes(visit.conversation.sourceId ?? visit.slug)) {
    return error(404, "not_found", "Shared request not found");
  }
  const body = await readJson(request);
  if (!["accepted", "done"].includes(body?.status)) return error(400, "bad_request", "Use accepted or done");
  try { return json({ status: (await updateRequestStatus(help.token, body.status)).status }); }
  catch (err) { return error(409, "invalid_transition", err.message); }
}
