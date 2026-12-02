"use client";

import { useEffect, useState } from "react";
import { prescriptionEntries, type PrescriptionVisit } from "@/lib/prescription-entries";
import PrescriptionsList from "@/components/prescriptions-list";

export default function SharedPrescriptions() {
  const [sharedVisits, setSharedVisits] = useState<PrescriptionVisit[] | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let pending = Promise.resolve();
    function load() {
      pending = pending.then(async () => {
        if (controller.signal.aborted) return;
        try {
          const response = await fetch("/api/family/visits?include=medications", { cache: "no-store", signal: controller.signal });
          if (!response.ok) throw new Error("Unable to load shared prescriptions. Please try again.");
          const result = await response.json();
          if (!controller.signal.aborted) { setSharedVisits(result.sharedVisits); setError(""); }
        } catch (err) {
          if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Unable to load shared prescriptions.");
        }
      });
    }
    load();
    window.addEventListener("focus", load);
    window.addEventListener("storage", load);
    return () => { controller.abort(); window.removeEventListener("focus", load); window.removeEventListener("storage", load); };
  }, [attempt]);

  if (!sharedVisits) return <main className="home-content" id="main-content"><h1>Prescriptions</h1>
    {error ? <p role="alert">{error} <button onClick={() => setAttempt((value) => value + 1)}>Try again</button></p> : <p role="status">Loading shared prescriptions…</p>}
  </main>;
  return <>
    {error && <p role="alert">{error} <button onClick={() => setAttempt((value) => value + 1)}>Try again</button></p>}
    <PrescriptionsList entries={prescriptionEntries(sharedVisits)} visitBase="/family-demo/visits" family />
  </>;
}
