import { listVisits } from "../../../../lib/store.mjs";
import { visitSummary, visitDetail } from "../../../../lib/summaries.mjs";
import { sharedSourcesForRequest } from "../../../../lib/family-demo-config";
import { json } from "../../_lib/http.js";
import { actionItemsFor } from "../../../../lib/action-items.mjs";

export async function GET(request) {
  const shared = new Set(sharedSourcesForRequest(request));
  const include = new URL(request.url).searchParams.get("include");
  const includeMedications = include === "medications";
  const visits = (await listVisits()).filter((visit) => visit.recap);
  const sharedVisits = visits.filter((visit) => shared.has(visit.conversation.sourceId ?? visit.slug));
  if (include === "action-items" || include === "home") {
    return json({
      sharedVisits: sharedVisits.map((visit) => ({ conversation: {
        id: visit.conversation.id,
        sourceId: visit.conversation.sourceId ?? visit.slug,
        title: visit.conversation.title,
        recordedAt: visit.conversation.recordedAt,
      } })),
      sharedActionItems: actionItemsFor(sharedVisits).map((task) => ({
        ...task, visitHref: task.visitHref.replace("/demo/visits", "/family-demo/visits"),
      })),
    });
  }
  return json({
    sharedVisits: sharedVisits.map((visit) => ({
      slug: visit.slug,
      conversation: {
        id: visit.conversation.id,
        sourceId: visit.conversation.sourceId ?? visit.slug,
        title: visit.conversation.title,
        recordedAt: visit.conversation.recordedAt,
        segments: visit.conversation.segments,
      },
      summary: visitSummary(visit).headline ?? "",
      audioUrl: `/api/family/visits/${encodeURIComponent(visit.slug)}/audio`,
      ...(includeMedications ? { medications: visitDetail(visit).medications } : {}),
    })),
    // No transcript, recap, medication, or audio data for an unshared visit.
    requestableVisits: visits.filter((visit) => !shared.has(visit.conversation.sourceId ?? visit.slug)).map((visit) => ({
      sourceId: visit.conversation.sourceId ?? visit.slug,
      title: visit.conversation.title,
      recordedAt: visit.conversation.recordedAt,
    })),
  });
}
