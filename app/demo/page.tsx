"use client";

import { useEffect, useRef, useState } from "react";
import Icon from "@/components/demo-icon";
import type { HomeData } from "@/lib/home-data";
import ShareVisit from "@/components/share-visit";
import { ParentVisitRequests } from "@/components/visit-requests";
import ActionItemsList from "@/components/action-items-list";

const visitDateFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

const visitClinicians: Record<string, string> = {
  "clip:01_medication_shared_decision": "Dr. Smith",
  "clip:02_methotrexate_full_consultation": "Dr. Srivastava",
  "clip:03_prescription_refill_counseling": "Pharmacist",
  "clip:05_anticoagulant_medication_error": "Dr. Adam",
  "clip:06_three_party_screening_consultation": "Emma",
};

const visitTitleOverrides: Record<string, string> = {
  "clip:01_medication_shared_decision": "Heartburn medicine review",
};

export default function Demo() {
  const [data, setData] = useState<HomeData | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const writing = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        // Home's visit previews and latest checklist arrive in one request.
        const response = await fetch("/api/home?include=home", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Unable to load Home. Please try again.");
        const result = await response.json();
        if (!controller.signal.aborted) { setData(result); setError(""); }
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Unable to load Home.");
      }
    }
    void load();
    const refresh = () => { if (!writing.current) void load(); };
    window.addEventListener("focus", refresh);
    window.addEventListener("storage", refresh);
    window.addEventListener("tandem-action-items-changed", refresh);
    return () => { controller.abort(); window.removeEventListener("focus", refresh); window.removeEventListener("storage", refresh); window.removeEventListener("tandem-action-items-changed", refresh); };
  }, [attempt]);

  async function toggleActionItem(id: string, completed: boolean) {
    const task = data?.actionItems.find((item) => item.id === id);
    if (!task || writing.current) return;
    writing.current = true; setSaving(true); setError("");
    try {
      const response = await fetch(`/api/visits/${encodeURIComponent(task.visitSlug)}/todos`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ itemId: task.itemId, completed }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error?.message ?? "Unable to save this action item.");
      setData((previous) => previous ? { ...previous, actionItems: previous.actionItems.map((item) => item.id === id ? { ...item, completed: result.item.status === "done" } : item) } : null);
    } catch (err) { setError(err instanceof Error ? err.message : "Unable to save this action item."); }
    finally { writing.current = false; setSaving(false); }
  }

  const dialog = useRef<HTMLDialogElement>(null);
  const [message, setMessage] = useState<{
    title: string;
    body: string;
    isVisit?: boolean;
    summary?: string;
    visitId?: string;
  }>({ title: "", body: "", isVisit: false });
  const [isReading, setIsReading] = useState(false);

  function stopReading() {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    setIsReading(false);
  }

  function showPreview(
    title: string,
    body: string,
    isVisit = false,
    summary = "",
    visitId = ""
  ) {
    stopReading();
    setMessage({ title, body, isVisit, summary, visitId });
    dialog.current?.showModal();
  }

  function handleDialogClick(event: React.MouseEvent<HTMLDialogElement>) {
    if (!dialog.current || event.target !== dialog.current) return;
    const rect = dialog.current.getBoundingClientRect();
    const isInside =
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom;
    if (!isInside) {
      dialog.current.close();
    }
  }

  function handleReadAloud() {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;

    if (isReading) {
      stopReading();
      return;
    }

    window.speechSynthesis.cancel();
    const textToRead = message.summary || message.body;
    if (!textToRead) return;

    const utterance = new SpeechSynthesisUtterance(textToRead);
    utterance.rate = 0.95;
    utterance.onend = () => setIsReading(false);
    utterance.onerror = () => setIsReading(false);

    setIsReading(true);
    window.speechSynthesis.speak(utterance);
  }

  return (
    <>
      <main className="home-content" id="main-content">
        <h1 className="home-greeting">Good morning, <span>{data?.owner.name ?? "Helen"}</span></h1>
        {error && <p role="alert">{error} <button onClick={() => setAttempt((value) => value + 1)}>Try again</button></p>}
        <div className="home-actions">
          {!data && !error && <p role="status">Loading your visits and action items…</p>}
          {data && <ActionItemsList tasks={data.actionItems} latest={data.homeVisits[0]} completedIds={data.actionItems.filter((item) => item.completed).map((item) => item.id)} onToggle={(id, completed) => void toggleActionItem(id, completed)} saving={saving} />}
          <ParentVisitRequests pendingOnly />
        </div>
        <section className="visits-section" id="visits" aria-labelledby="visits-heading">
          <h2 id="visits-heading"><Icon name="visit" />Your visits</h2>
          <div className="visits-list">
            {data?.homeVisits.map(({ conversation, summary }) => {
              const title = visitTitleOverrides[conversation.id] ?? conversation.title;
              const clinician = visitClinicians[conversation.id];
              const formattedDate = visitDateFormat.format(new Date(conversation.recordedAt));
              const dateText = clinician ? `${formattedDate} · ${clinician}` : formattedDate;
              const previewBody = summary
                ? `${dateText}. ${summary}`
                : `${dateText}. No recap is available yet.`;

              return (
                <button
                  key={conversation.id}
                  className="visit-card"
                  onClick={() =>
                    showPreview(
                      title,
                      previewBody,
                      true,
                      summary,
                      `visit-${conversation.sourceId}`
                    )
                  }
                >
                  <span className="visit-copy">
                    <span className="visit-title">{title}</span>
                    <span className="visit-date">{dateText}</span>
                  </span>
                  <Icon name="chevron" />
                </button>
              );
            })}
          </div>
          {data?.homeVisits.length === 0 && <p>No processed visits yet.</p>}
        </section>
      </main>
      <dialog
        ref={dialog}
        className="preview-dialog"
        aria-labelledby="preview-title"
        onClose={stopReading}
        onClick={handleDialogClick}
      >
        <button
          type="button"
          className="dialog-dismiss"
          onClick={() => dialog.current?.close()}
          aria-label="Dismiss"
          title="Dismiss"
        >
          ×
        </button>
        <h2 id="preview-title">{message.title}</h2>
        <p>{message.body}</p>
        {message.isVisit && (
          <ShareVisit
            title={message.title}
            summary={message.summary || message.body}
            visitId={message.visitId || ""}
          />
        )}
        <div className="preview-dialog-actions">
          {message.isVisit && (
            <button
              type="button"
              className={`read-aloud-button${isReading ? " reading" : ""}`}
              onClick={handleReadAloud}
              aria-label={isReading ? "Stop reading summary aloud" : "Read visit summary aloud"}
            >
              <Icon name="volume" />
              <span>{isReading ? "Stop reading" : "Read aloud"}</span>
            </button>
          )}
          <form method="dialog"><button className="dialog-close">Got it</button></form>
        </div>
      </dialog>
    </>
  );
}
