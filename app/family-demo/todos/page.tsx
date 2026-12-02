"use client";

import { useEffect, useState } from "react";
import { SchedulingHelpAlerts } from "@/components/scheduling-help";
import ActionItemsList from "@/components/action-items-list";
import type { FamilyActionItemsData } from "@/lib/family-action-items-data";

export default function SharedActionItems() {
  const [data, setData] = useState<FamilyActionItemsData | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let pending = Promise.resolve();
    function load() {
      pending = pending.then(async () => {
        if (controller.signal.aborted) return;
        try {
          const response = await fetch("/api/family/visits?include=action-items", { cache: "no-store", signal: controller.signal });
          if (!response.ok) throw new Error("Unable to load shared action items. Please try again.");
          const result = await response.json();
          if (!controller.signal.aborted) { setData(result); setError(""); }
        } catch (err) {
          if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Unable to load shared action items.");
        }
      });
    }
    load();
    window.addEventListener("focus", load);
    window.addEventListener("storage", load);
    window.addEventListener("tandem-action-items-changed", load);
    return () => { controller.abort(); window.removeEventListener("focus", load); window.removeEventListener("storage", load); window.removeEventListener("tandem-action-items-changed", load); };
  }, [attempt]);

  return <main className="home-content" id="main-content"><h1>Action items</h1>
    {error && <p role="alert">{error} <button onClick={() => setAttempt((value) => value + 1)}>Try again</button></p>}
    {!data && !error && <p role="status">Loading shared action items…</p>}
    {data && <>
      <SchedulingHelpAlerts tasks={data.sharedActionItems} />
      <ActionItemsList allVisits tasks={data.sharedActionItems} latest={data.sharedVisits[0]} family completedIds={data.sharedActionItems.filter((task) => task.completed).map((task) => task.id)} />
    </>}
  </main>;
}
