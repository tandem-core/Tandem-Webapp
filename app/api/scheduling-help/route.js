import { listRequests } from "../../../lib/db.mjs";
import { listVisits } from "../../../lib/store.mjs";
import { sharedSourcesForRequest } from "../../../lib/family-demo-config";
import { json } from "../_lib/http.js";

export async function GET(request) {
  const family = new URL(request.url).searchParams.get("audience") === "family";
  const [requests, visits] = await Promise.all([listRequests(), listVisits()]);
  const shared = new Set(sharedSourcesForRequest(request));
  const latest = new Map();
  for (const help of requests) {
    const taskId = `${help.conversationId}/${help.followUpId}`;
    if (latest.has(taskId) || help.helperId !== "lisa") continue;
    latest.set(taskId, help);
  }
  const statuses = { requested: "requested", accepted: "helping", done: "handled" };
  return json({ requests: [...latest.entries()].flatMap(([taskId, help]) => {
    const visit = visits.find((visit) => visit.conversation.id === help.conversationId);
    const item = visit?.recap?.followUps?.find((item) => item.id === help.followUpId && !item.hidden);
    if (!visit || !item || !statuses[help.status] || (family && !shared.has(visit.conversation.sourceId ?? visit.slug))) return [];
    return [{ id: help.id, taskId, visitSlug: visit.slug, itemId: help.followUpId, status: statuses[help.status] }];
  }) });
}
