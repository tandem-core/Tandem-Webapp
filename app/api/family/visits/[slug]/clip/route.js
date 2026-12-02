import { getVisit } from "../../../../../../lib/store.mjs";
import { sharedSourcesForRequest } from "../../../../../../lib/family-demo-config";
import { GET as ownerClip } from "../../../../audio/[slug]/clip/route.js";

export async function GET(request, context) {
  const { slug } = await context.params;
  const visit = await getVisit(slug);
  if (!visit?.recap || !sharedSourcesForRequest(request).includes(visit.conversation.sourceId ?? visit.slug)) {
    return new Response("Not found", { status: 404 });
  }
  return ownerClip(request, context);
}
