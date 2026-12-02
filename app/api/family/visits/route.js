import { listVisits } from "../../../../lib/store.mjs";
import { visitSummary } from "../../../../lib/summaries.mjs";
import { sharedSourcesForRequest } from "../../../../lib/family-demo-config";
import { json } from "../../_lib/http.js";

export async function GET(request) {
  const shared = new Set(sharedSourcesForRequest(request));
  const visits = (await listVisits()).filter((visit) => visit.recap);
  return json({
    sharedVisits: visits.filter((visit) => shared.has(visit.conversation.sourceId ?? visit.slug)).map((visit) => ({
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
    })),
    // No transcript, recap, medication, or audio data for an unshared visit.
    requestableVisits: visits.filter((visit) => !shared.has(visit.conversation.sourceId ?? visit.slug)).map((visit) => ({
      sourceId: visit.conversation.sourceId ?? visit.slug,
      title: visit.conversation.title,
      recordedAt: visit.conversation.recordedAt,
    })),
  });
}
