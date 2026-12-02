"use client";

import { useEffect, useState } from "react";
import { ParentVisitRequests } from "@/components/visit-requests";
import Link from "next/link";
import Icon from "@/components/demo-icon";
import type { VisitRecord } from "@/lib/visit-records";
import type { Answer } from "@/components/medicine-name-check";
import MedicineNameCheck from "@/components/medicine-name-check";
import { medicineExcerpts } from "@/lib/medicine-excerpts";
import ShareVisit from "@/components/share-visit";

function timestamp(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

const dateFormat = new Intl.DateTimeFormat("en-US", {
  month: "short", day: "numeric", year: "numeric", timeZone: "UTC",
});

export default function Visits() {
  const [visits, setVisits] = useState<VisitRecord[] | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/home?include=visit-details", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Unable to load visits. Please try again.");
        const data = await response.json();
        if (!controller.signal.aborted) { setVisits(data.visitDetails); setError(""); }
      } catch (err) {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Unable to load visits.");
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
  return (
    <main className="home-content" id="main-content">
      <h1>Visits</h1>
      <Link href="/demo/process" className="read-aloud-button" style={{ marginTop: 20 }}>Process a recording</Link>
      <ParentVisitRequests pendingOnly />
      {error && <p role="alert">{error} <button onClick={() => setAttempt((value) => value + 1)}>Try again</button></p>}
      {!visits && !error && <p role="status">Loading visits…</p>}
      {visits?.length === 0 && <p>No processed visits yet.</p>}
      <div className="recordings-list">
        {visits?.map(({ slug, conversation, summary, medications, audioUrl }) => (
          <article className="recording-card" id={`visit-${conversation.sourceId}`} key={conversation.id}>
            <div className="recording-heading">
              <span className="recording-icon"><Icon name="visit" /></span>
              <div>
                <h2>{conversation.title}</h2>
                <p className="recording-meta">
                  <time dateTime={conversation.recordedAt}>{dateFormat.format(new Date(conversation.recordedAt))}</time>
                </p>
              </div>
            </div>
            <audio controls preload="none" aria-label={`Listen to ${conversation.title}`}>
              <source src={audioUrl} type="audio/mpeg" />
              <a href={audioUrl}>Download recording</a>
            </audio>
            <MedicineNameCheck
              medicines={medications.filter((medicine) => !medicine.nameResolved).map((medicine) => {
                const segment = conversation.segments.find((segment) => medicine.evidence.includes(segment.idx));
                const excerpt = medicineExcerpts[`${conversation.id}/${medicine.id}`] ?? {
                  audioUrl: segment && segment.end > segment.start ? `/api/audio/${encodeURIComponent(slug)}/clip?start=${segment.start}&end=${segment.end}` : audioUrl,
                  durationSec: segment ? Math.ceil(segment.end - segment.start) : 0,
                };
                return {
                  id: medicine.id,
                  heardAs: medicine.heardAs,
                  suggestedName: medicine.suggestion?.name ?? null,
                  audioUrl: excerpt.audioUrl,
                  durationSec: excerpt.durationSec,
                };
              })}
              onSave={(id, answer) => saveName(slug, id, answer)}
            />
            <details className="recording-details">
              <summary>Visit recap</summary>
              <div className="recording-detail-body">
                <p>{summary}</p>
              </div>
            </details>
            <details className="recording-details">
              <summary>Transcript</summary>
              <div className="transcript-segments" tabIndex={0} role="region" aria-label={`${conversation.title} transcript`}>
                {conversation.segments.map((segment) => (
                  <p key={segment.idx}><span className="transcript-time">{timestamp(segment.start)}</span><span>{segment.text}</span></p>
                ))}
              </div>
            </details>
            <ShareVisit title={conversation.title} summary={summary} visitId={`visit-${conversation.sourceId}`} />
          </article>
        ))}
      </div>
    </main>
  );
}
