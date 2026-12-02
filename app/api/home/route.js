import { listVisits } from "../../../lib/store.mjs";
import { listRequests } from "../../../lib/db.mjs";
import { getHousehold } from "../../../lib/household.mjs";
import { visitSummary, visitDetail } from "../../../lib/summaries.mjs";
import { sttProvider } from "../../../lib/transcribe.mjs";
import { json, options } from "../_lib/http.js";
import { actionItemsFor } from "../../../lib/action-items.mjs";

export const OPTIONS = options;

/** Home screen: owner, visits newest first, help requests, and what the server can do. */
export async function GET(request) {
  const [household, visits, requests] = await Promise.all([getHousehold(), listVisits(), listRequests()]);
  const include = new URL(request.url).searchParams.get("include");
  return json({
    ...(["action-items", "home"].includes(include) ? { actionItems: actionItemsFor(visits.filter((visit) => visit.recap)) } : {}),
    ...(include === "home" ? {
      homeVisits: visits.filter((visit) => visit.recap).map((visit) => ({
        conversation: {
          id: visit.conversation.id,
          sourceId: visit.conversation.sourceId ?? visit.slug,
          title: visit.conversation.title,
          recordedAt: visit.conversation.recordedAt,
        },
        summary: visitSummary(visit, requests).headline ?? "",
      })),
    } : {}),
    ...(include === "visit-details" ? {
      visitDetails: visits.filter((visit) => visit.recap).map((visit) => ({
        slug: visit.slug,
        conversation: { ...visit.conversation, sourceId: visit.conversation.sourceId ?? visit.slug },
        summary: visitSummary(visit, requests).headline ?? "",
        audioUrl: `/api/audio/${visit.slug}`,
        medications: visitDetail(visit, requests).medications,
      })),
    } : {}),
    owner: household.owner,
    helpers: household.helpers,
    visits: visits.filter((v) => v.recap).map((v) => visitSummary(v, requests)),
    requests: requests.map((r) => ({
      id: r.id,
      title: r.snapshot.title,
      helperName: r.helperName,
      status: r.status,
      helperNote: r.helperNote,
      updatedAt: r.updatedAt,
    })),
    capabilities: { speechToText: Boolean(sttProvider()) },
  });
}
