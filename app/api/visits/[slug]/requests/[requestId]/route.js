import { getVisit } from "../../../../../../lib/store.mjs";
import { getRequestById, updateRequestStatus } from "../../../../../../lib/db.mjs";
import { json, error, readJson } from "../../../../_lib/http.js";

export async function POST(request, { params }) {
  const { slug, requestId } = await params;
  const [visit, help] = await Promise.all([getVisit(slug), getRequestById(requestId)]);
  if (!visit || !help || help.conversationId !== visit.conversation.id) return error(404, "not_found", "Request not found");
  const body = await readJson(request);
  if (body?.status !== "cancelled") return error(400, "bad_request", "Use cancelled to cancel a request");
  try { return json({ status: (await updateRequestStatus(help.token, "cancelled")).status }); }
  catch (err) { return error(409, "invalid_transition", err.message); }
}
