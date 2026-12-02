import { visibleItems } from "./review.mjs";

// Keep the existing checklist's presentation shape; its source is now the store.
export function actionItemsFor(visits) {
  return visits.flatMap((visit) => visibleItems(visit.recap, "followUps").map((item) => ({
    id: `${visit.conversation.id}/${item.id}`,
    itemId: item.id,
    visitSlug: visit.slug,
    title: item.title,
    detail: item.detail,
    dueBy: item.dueBy ?? null,
    approximate: false,
    when: item.when ?? null,
    visitTitle: visit.conversation.title,
    recordedAt: visit.conversation.recordedAt,
    visitHref: `/demo/visits#visit-${visit.conversation.sourceId ?? visit.slug}`,
    completed: item.status === "done",
  }))).sort((a, b) => {
    if (a.dueBy && b.dueBy) return a.dueBy.localeCompare(b.dueBy);
    if (a.dueBy) return -1;
    if (b.dueBy) return 1;
    return b.recordedAt.localeCompare(a.recordedAt);
  });
}
