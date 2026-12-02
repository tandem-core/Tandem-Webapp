"use client";

import { useEffect, useState } from "react";
import { prescriptionEntries } from "@/lib/prescription-entries";
import PrescriptionsList from "@/components/prescriptions-list";
import type { VisitRecord } from "@/lib/visit-records";
import type { Answer } from "@/components/medicine-name-check";

export default function Prescriptions() {
  const [visits, setVisits] = useState<VisitRecord[] | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/home?include=visit-details", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Unable to load prescriptions. Please try again.");
        const data = await response.json();
        if (!controller.signal.aborted) { setVisits(data.visitDetails); setError(""); }
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Unable to load prescriptions.");
      }
    }
    void load();
    return () => controller.abort();
  }, [attempt]);

  async function saveName(slug: string, medId: string, answer: Answer) {
    const body = answer.kind === "corrected" ? { correctedName: answer.name } : { answer: answer.kind === "confirmed" ? "yes" : "unsure" };
    const response = await fetch(`/api/visits/${encodeURIComponent(slug)}/medications/${encodeURIComponent(medId)}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error?.message ?? "Unable to save the medicine name.");
    setVisits((previous) => previous?.map((visit) => visit.slug !== slug ? visit : {
      ...visit, summary: data.summary, medications: visit.medications.map((med) => med.id !== medId ? med : {
        ...med, ownerAnswer: data.medication.ownerAnswer, nameResolved: data.medication.ownerAnswer?.answer === "yes",
      }),
    }) ?? null);
  }

  if (!visits) return <main className="home-content" id="main-content"><h1>Prescriptions</h1>
    {error ? <p role="alert">{error} <button onClick={() => setAttempt((value) => value + 1)}>Try again</button></p> : <p role="status">Loading prescriptions…</p>}
  </main>;
  return <PrescriptionsList entries={prescriptionEntries(visits)} onSaveName={saveName} />;
}
