import type { PrescriptionMedication } from "@/lib/prescription-entries";

export type VisitRecord = {
  slug: string;
  conversation: {
    id: string; sourceId: string; title: string; recordedAt: string;
    segments: { idx: number; start: number; end: number; text: string }[];
  };
  summary: string;
  audioUrl: string;
  medications: (PrescriptionMedication & {
    id: string; heardAs: string; nameState: string; nameResolved: boolean;
    suggestion: { name: string } | null; evidence: number[];
    ownerAnswer: { answer: "yes" | "no" | "unsure"; name?: string } | null;
  })[];
};
