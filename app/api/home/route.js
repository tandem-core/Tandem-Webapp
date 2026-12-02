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
  return json({
    ...(new URL(request.url).searchParams.get("include") === "action-items" ? { actionItems: actionItemsFor(visits.filter((visit) => visit.recap)) } : {}),
    ...(new URL(request.url).searchParams.get("include") === "visit-details" ? {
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
