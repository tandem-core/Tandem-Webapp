export type PrescriptionMedication = {
  id: string; role: string; roleDetail?: string; kind: string; nameState: string; heardAs: string;
  rxnorm: { name: string } | null;
  suggestion: { name: string } | null;
  doseStatements: { text: string; unclear: boolean; evidence?: number[] }[];
  evidence?: number[];
  ownerAnswer?: { answer: string; name?: string } | null;
  displayName?: string;
  nameResolved?: boolean;
};
export type PrescriptionVisit = {
  slug?: string;
  conversation: { id: string; sourceId: string; title: string; recordedAt: string; segments?: { idx: number; start: number; end: number; text: string }[] };
  medications: PrescriptionMedication[];
};

export function prescriptionEntries(visits: PrescriptionVisit[]) {
  return visits.flatMap(({ conversation, medications, slug }) => medications
  .filter((medicine) => ["started", "changed", "existing"].includes(medicine.role) ||
    (medicine.role === "proposed" && medicine.kind === "specific") ||
    (conversation.id === "clip:01_medication_shared_decision" &&
      (medicine.role === "not_chosen" || ["Tums", "Gaviscon"].includes(medicine.heardAs))))
  .map((medicine) => ({ conversation, medicine, key: `${conversation.id}/${medicine.id}`, slug }))
);
}
