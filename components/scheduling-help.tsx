"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { familyVoice } from "@/lib/family-demo-config";
import type { ActionItem } from "@/lib/action-items";
import { cancelSchedulingHelp, completeSchedulingHelp, refreshSchedulingHelp, requestSchedulingHelp, updateSchedulingHelp, useSchedulingHelpState } from "@/lib/scheduling-help";
import styles from "./scheduling-help.module.css";

type Task = ActionItem;
const dateFormat = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

export function SchedulingHelpButton({ task }: { task: Task }) {
  const { requests, loading, error: loadError } = useSchedulingHelpState("owner");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const writing = useRef(false);
  async function act(action: () => Promise<void>) {
    if (writing.current) return;
    writing.current = true; setSaving(true); setError("");
    try { await action(); }
    catch (err) { setError(err instanceof Error ? err.message : "Unable to save the scheduling request."); }
    finally { writing.current = false; setSaving(false); }
  }
  const request = requests.find((item) => item.taskId === task.id);
  if (!/book|follow.up|appointment|schedul/i.test(task.title)) return null;
  return <div className={styles.parentControl}>
    {request?.status === "requested" ? <><p role="status">Jessica has been asked to help schedule this appointment.</p><button disabled={saving || loading} className={styles.secondary} type="button" onClick={() => void act(() => cancelSchedulingHelp(task))}>Cancel request</button></> :
      request?.status === "helping" ? <><p role="status">Jessica is helping schedule this appointment.</p><button disabled={saving || loading} className={styles.secondary} type="button" onClick={() => void act(() => cancelSchedulingHelp(task))}>Cancel request</button></> :
      <>{request?.status === "handled" && <p role="status">Jessica marked your scheduling request as handled.</p>}<button disabled={saving || loading || Boolean(loadError)} type="button" onClick={() => void act(() => requestSchedulingHelp(task))}>Ask Jessica to help schedule</button></>}
    {saving && <p role="status">Saving…</p>}
    {(error || loadError) && <p role="alert">{error || loadError}{loadError && <button type="button" onClick={() => void refreshSchedulingHelp("owner")}>Try again</button>}</p>}
  </div>;
}

export function SchedulingHelpAlerts({ tasks }: { tasks: Task[] }) {
  const { requests, error: loadError } = useSchedulingHelpState("family");
  const [savingTask, setSavingTask] = useState<string | null>(null);
  const [error, setError] = useState<{ taskId: string; message: string } | null>(null);
  const writing = useRef(false);
  async function act(task: Task, action: () => Promise<void>) {
    if (writing.current) return;
    writing.current = true; setSavingTask(task.id); setError(null);
    try { await action(); }
    catch (err) { setError({ taskId: task.id, message: err instanceof Error ? err.message : "Unable to save completion. Please try again." }); }
    finally { writing.current = false; setSavingTask(null); }
  }
  // Requests must never reveal an unshared task's title, date, or visit context.
  const visible = requests.filter((request) => request.status !== "handled" && tasks.some((task) => task.id === request.taskId));
  if (!visible.length) return loadError ? <p role="alert">{loadError} <button onClick={() => void refreshSchedulingHelp("family")}>Try again</button></p> : null;
  return <section className={styles.alerts} aria-label="Scheduling help requests">
    {visible.map((request) => {
      const task = tasks.find((item) => item.id === request.taskId)!;
      return <article className={styles.alert} key={task.id} role={request.status === "requested" ? "alert" : "status"}>
        <div className={styles.heading}><span className={styles.indicator} aria-hidden="true">!</span><span className={styles.badge}>{request.status === "requested" ? "Help requested" : "You’re helping"}</span></div>
        <h2>Helen is requesting help scheduling {/follow.up/i.test(task.title) ? "a follow-up" : "an appointment"}</h2>
        <p className={styles.context}>From her <strong>{dateFormat.format(new Date(task.recordedAt))}</strong> visit: <strong>{task.visitTitle}</strong>.</p>
        <h3>{familyVoice(task.title)}</h3>
        {(task.dueBy || task.when) && <p className={styles.timing}>{task.dueBy ? `${task.approximate ? "Follow-up around" : "Visit target:"} ${dateFormat.format(new Date(`${task.dueBy}T00:00:00Z`))}` : task.when}</p>}
        <Link className={styles.link} href={task.visitHref}>View shared visit →</Link>
        <div className={styles.actions}>
          {request.status === "requested" && <button type="button" disabled={savingTask !== null} onClick={() => void act(task, () => updateSchedulingHelp(task, "helping"))}>I’ll help schedule</button>}
          {request.status === "helping" && <button type="button" disabled={savingTask !== null} onClick={() => void act(task, () => completeSchedulingHelp(task))}>{savingTask === task.id ? "Saving…" : "Mark as handled"}</button>}
        </div>
        {error?.taskId === task.id && <p role="alert">{error.message}</p>}
      </article>;
    })}
  </section>;
}
