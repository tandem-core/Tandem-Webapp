"use client";

import { useEffect, useState } from "react";
import { SchedulingHelpAlerts } from "@/components/scheduling-help";
import Link from "next/link";
import Icon from "@/components/demo-icon";
import ActionItemsList from "@/components/action-items-list";
import type { FamilyActionItemsData } from "@/lib/family-action-items-data";
import styles from "./family.module.css";

const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

export default function FamilyHome() {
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
          const response = await fetch("/api/family/visits?include=home", { cache: "no-store", signal: controller.signal });
          if (!response.ok) throw new Error("Unable to load Family Home. Please try again.");
          const result = await response.json();
          if (!controller.signal.aborted) { setData(result); setError(""); }
        } catch (err) {
          if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Unable to load Family Home.");
        }
      });
    }
    load();
    window.addEventListener("focus", load);
    window.addEventListener("storage", load);
    window.addEventListener("tandem-action-items-changed", load);
    return () => { controller.abort(); window.removeEventListener("focus", load); window.removeEventListener("storage", load); window.removeEventListener("tandem-action-items-changed", load); };
  }, [attempt]);
  const { sharedVisits, sharedActionItems } = data ?? { sharedVisits: [], sharedActionItems: [] };
  return <main className="home-content" id="main-content">
    <h1 className="home-greeting">Hello, <span>Jessica</span></h1>
    <p className={styles.intro}>Stay in the loop with your parent, Helen Doe.</p>
    {error && <p role="alert">{error} <button onClick={() => setAttempt((value) => value + 1)}>Try again</button></p>}
    {!data && !error && <p role="status">Loading shared visits and action items…</p>}
    {data && <SchedulingHelpAlerts tasks={sharedActionItems} />}
    <section className={styles.banner} aria-label="Sharing overview">
      <span className={styles.avatar} aria-hidden="true">HD</span>
      <div><h2>Shared by Helen</h2><p>Only visits and files Helen has shared with you appear here.</p></div>
    </section>
    {sharedVisits[0] && <ActionItemsList tasks={sharedActionItems} latest={sharedVisits[0]} family completedIds={sharedActionItems.filter((task) => task.completed).map((task) => task.id)} />}
    <section className="visits-section" aria-labelledby="shared-visits-heading">
      <h2 id="shared-visits-heading"><Icon name="visit" />Shared visits</h2>
      <div className="visits-list">{sharedVisits.map(({ conversation }) => <Link className="visit-card" key={conversation.id} href={`/family-demo/visits#visit-${conversation.sourceId}`}>
        <span className="visit-copy"><span className="visit-title">{conversation.title}</span><span className="visit-date">{dateFormat.format(new Date(conversation.recordedAt))} · Shared by Helen</span></span><Icon name="chevron" />
      </Link>)}</div>
      {data && !sharedVisits.length && <p className={styles.intro}>Helen hasn’t shared any visits yet.</p>}
    </section>
    <Link className={styles.link} href="/family-demo/prescriptions">View shared prescriptions <span aria-hidden="true">→</span></Link>
  </main>;
}
