"use client";

import { useEffect, useRef, useState } from "react";
import ActionItemsList from "@/components/action-items-list";
import type { SavedActionItem } from "@/lib/action-items";

export default function ApiActionItems() {
  const [tasks, setTasks] = useState<SavedActionItem[] | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const writing = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        // One read for this page. The other pages keep their original components.
        const response = await fetch("/api/home?include=action-items", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Unable to load action items. Please try again.");
        const data = await response.json();
        if (!controller.signal.aborted) { setTasks(data.actionItems); setError(""); }
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Unable to load action items.");
      }
    }
    void load();
    const refresh = () => { if (!writing.current) void load(); };
    window.addEventListener("focus", refresh);
    window.addEventListener("storage", refresh);
    window.addEventListener("tandem-action-items-changed", refresh);
    return () => { controller.abort(); window.removeEventListener("focus", refresh); window.removeEventListener("storage", refresh); window.removeEventListener("tandem-action-items-changed", refresh); };
  }, [attempt]);

  async function toggle(id: string, completed: boolean) {
    const task = tasks?.find((task) => task.id === id);
    if (!task || writing.current) return;
    writing.current = true; setSaving(true); setError("");
    try {
      const response = await fetch(`/api/visits/${encodeURIComponent(task.visitSlug)}/todos`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ itemId: task.itemId, completed }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error?.message ?? "Unable to save this action item.");
      setTasks((previous) => previous?.map((item) => item.id === id ? { ...item, completed: data.item.status === "done" } : item) ?? null);
    } catch (err) { setError(err instanceof Error ? err.message : "Unable to save this action item."); }
    finally { writing.current = false; setSaving(false); }
  }

  return <>
    {error && <p role="alert">{error} <button onClick={() => setAttempt((value) => value + 1)}>Try again</button></p>}
    {!tasks && !error && <p role="status">Loading action items…</p>}
    {tasks && <ActionItemsList allVisits tasks={tasks} completedIds={tasks.filter((task) => task.completed).map((task) => task.id)} onToggle={(id, completed) => void toggle(id, completed)} saving={saving} />}
  </>;
}
