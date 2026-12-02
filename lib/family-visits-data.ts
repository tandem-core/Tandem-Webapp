import type { VisitRecord } from "@/lib/visit-records";

export type FamilyVisitsData = {
  sharedVisits: Pick<VisitRecord, "slug" | "conversation" | "summary" | "audioUrl">[];
  requestableVisits: { sourceId: string; title: string; recordedAt: string }[];
};
