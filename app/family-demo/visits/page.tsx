"use client";

import { useEffect, useState } from "react";
import { RequestVisitList } from "@/components/visit-requests";
import { familyVoice } from "@/lib/family-demo-config";
import type { FamilyVisitsData } from "@/lib/family-visits-data";
import Icon from "@/components/demo-icon";
import styles from "../family.module.css";

const dateFormat = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
function time(seconds: number) { return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`; }

export default function SharedVisits() {
  const [data, setData] = useState<FamilyVisitsData | null>(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let pending = Promise.resolve();
    function load() {
      pending = pending.then(async () => {
        if (controller.signal.aborted) return;
        try {
          const response = await fetch("/api/family/visits", { cache: "no-store", signal: controller.signal });
          if (!response.ok) throw new Error("Unable to load shared visits. Please try again.");
          const result = await response.json();
          if (!controller.signal.aborted) { setData(result); setError(""); }
        } catch (err) {
          if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Unable to load shared visits.");
        }
      });
    }
    load();
    // Keep the existing same-browser approval flow working after returning here.
    window.addEventListener("focus", load);
    window.addEventListener("storage", load);
    return () => { controller.abort(); window.removeEventListener("focus", load); window.removeEventListener("storage", load); };
  }, [attempt]);
  const { sharedVisits, requestableVisits } = data ?? { sharedVisits: [], requestableVisits: [] };
  return <main className="home-content" id="main-content">
    <h1>Shared visits</h1>
    <p className={styles.intro}>Recordings, recaps, and transcripts Helen has shared with you.</p>
    {error && <p role="alert">{error} <button onClick={() => setAttempt((value) => value + 1)}>Try again</button></p>}
    {!data && !error && <p role="status">Loading shared visits…</p>}
    <div className="recordings-list">{sharedVisits.map(({ conversation, summary, audioUrl }) => <article className="recording-card" id={`visit-${conversation.sourceId}`} key={conversation.id}>
      <div className="recording-heading"><span className="recording-icon"><Icon name="visit" /></span><div>
        <h2>{conversation.title}</h2><p className="recording-meta"><time dateTime={conversation.recordedAt}>{dateFormat.format(new Date(conversation.recordedAt))}</time> · Shared by Helen</p>
      </div></div>
      <audio controls preload="none" aria-label={`Helen’s shared recording: ${conversation.title}`}><source src={audioUrl} type="audio/mpeg" /><a href={audioUrl}>Download shared recording</a></audio>
      <details className="recording-details" open><summary>Visit recap</summary><div className="recording-detail-body"><p>{familyVoice(summary)}</p></div></details>
      <details className="recording-details"><summary>Transcript</summary><div className="transcript-segments" tabIndex={0} role="region" aria-label={`${conversation.title} shared transcript`}>
        {conversation.segments.map((segment) => <p key={segment.idx}><span className="transcript-time">{time(segment.start)}</span><span>{segment.text}</span></p>)}
      </div></details>
    </article>)}</div>
    {data && <RequestVisitList visits={requestableVisits} />}
    {data && !sharedVisits.length && <p className={styles.intro}>Helen hasn’t shared any visits yet.</p>}
  </main>;
}
