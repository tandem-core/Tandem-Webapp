"use client";

import { useSyncExternalStore } from "react";

type Audience = "owner" | "family";
type TaskRef = string | { id: string; visitSlug?: string; itemId?: string };
export type SchedulingHelp = { id: string; taskId: string; visitSlug: string; itemId: string; status: "requested" | "helping" | "handled" };
type State = { requests: SchedulingHelp[]; loading: boolean; error: string };
const initial: State = { requests: [], loading: true, error: "" };
const stores = {
  owner: { state: initial, listeners: new Set<() => void>(), pending: null as Promise<void> | null },
  family: { state: initial, listeners: new Set<() => void>(), pending: null as Promise<void> | null },
};

function publish(audience: Audience, state: State) {
  stores[audience].state = state;
  stores[audience].listeners.forEach((listener) => listener());
}

// All scheduling controls on a page share this read; no per-button requests.
export async function refreshSchedulingHelp(audience: Audience = "owner", fresh = false) {
  const store = stores[audience];
  if (store.pending) {
    await store.pending;
    if (fresh) return refreshSchedulingHelp(audience);
    return;
  }
  const run = (async () => {
    try {
      const response = await fetch(`/api/scheduling-help?audience=${audience}`, { cache: "no-store" });
      if (!response.ok) throw new Error("Unable to load scheduling requests. Please try again.");
      const result = await response.json();
      const changed = JSON.stringify(store.state.requests) !== JSON.stringify(result.requests);
      publish(audience, { requests: result.requests, loading: false, error: "" });
      if (changed) window.dispatchEvent(new Event("tandem-action-items-changed"));
    } catch (err) {
      publish(audience, { ...store.state, loading: false, error: err instanceof Error ? err.message : "Unable to load scheduling requests." });
    }
  })();
  store.pending = run;
  try { await run; } finally { store.pending = null; }
}

function subscribe(audience: Audience, callback: () => void) {
  const store = stores[audience];
  store.listeners.add(callback);
  const refresh = () => { if (!document.hidden) void refreshSchedulingHelp(audience); };
  // A single subscription per audience owns polling and cross-tab updates.
  if (store.listeners.size === 1) {
    refresh();
    const timer = window.setInterval(refresh, 10000);
    const channel = "BroadcastChannel" in window ? new window.BroadcastChannel("tandem-scheduling-updates") : null;
    const receive = () => { refresh(); window.dispatchEvent(new Event("tandem-action-items-changed")); };
    channel?.addEventListener("message", receive);
    window.addEventListener("focus", refresh);
    window.addEventListener("storage", refresh);
    cleanups[audience] = () => { clearInterval(timer); channel?.close(); window.removeEventListener("focus", refresh); window.removeEventListener("storage", refresh); };
  }
  return () => { store.listeners.delete(callback); if (!store.listeners.size) { cleanups[audience]?.(); delete cleanups[audience]; } };
}
const cleanups: Partial<Record<Audience, () => void>> = {};
const subscribeOwner = (callback: () => void) => subscribe("owner", callback);
const subscribeFamily = (callback: () => void) => subscribe("family", callback);
const ownerSnapshot = () => stores.owner.state;
const familySnapshot = () => stores.family.state;
const serverSnapshot = () => initial;

export function useSchedulingHelpState(audience: Audience = "owner") {
  return useSyncExternalStore(audience === "owner" ? subscribeOwner : subscribeFamily, audience === "owner" ? ownerSnapshot : familySnapshot, serverSnapshot);
}

function taskParts(task: TaskRef) {
  const id = typeof task === "string" ? task : task.id;
  const separator = id.lastIndexOf("/");
  if (separator < 1) throw new Error("This action item has no source visit.");
  return {
    id,
    slug: typeof task === "string" ? id.slice(0, separator).replace(/[^a-zA-Z0-9_.-]/g, "_") : task.visitSlug ?? id.slice(0, separator).replace(/[^a-zA-Z0-9_.-]/g, "_"),
    itemId: typeof task === "string" ? id.slice(separator + 1) : task.itemId ?? id.slice(separator + 1),
  };
}

async function mutate(path: string, body: unknown) {
  const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error?.message ?? "Unable to save the scheduling request. Please try again.");
  await Promise.all([refreshSchedulingHelp("owner", true), refreshSchedulingHelp("family", true)]);
  window.dispatchEvent(new Event("tandem-action-items-changed"));
  if ("BroadcastChannel" in window) {
    const channel = new window.BroadcastChannel("tandem-scheduling-updates");
    channel.postMessage("changed"); channel.close();
  }
}

export async function requestSchedulingHelp(task: TaskRef) {
  const { slug, itemId } = taskParts(task);
  await mutate(`/api/visits/${encodeURIComponent(slug)}/requests`, { itemId, helperId: "lisa", requireSharedVisit: true });
}

async function existing(task: TaskRef, audience: Audience) {
  await refreshSchedulingHelp(audience, true);
  if (stores[audience].state.error) throw new Error(stores[audience].state.error);
  const parts = taskParts(task);
  const request = stores[audience].state.requests.find((request) => request.taskId === parts.id);
  if (!request) throw new Error("This scheduling request is no longer available. Please refresh.");
  return request;
}

export async function cancelSchedulingHelp(task: TaskRef) {
  const request = await existing(task, "owner");
  await mutate(`/api/visits/${encodeURIComponent(request.visitSlug)}/requests/${encodeURIComponent(request.id)}`, { status: "cancelled" });
}

export async function updateSchedulingHelp(task: TaskRef, status: "helping" | "handled") {
  const request = await existing(task, "family");
  await mutate(`/api/family/visits/${encodeURIComponent(request.visitSlug)}/requests/${encodeURIComponent(request.id)}`, { status: status === "helping" ? "accepted" : "done" });
}

export async function completeSchedulingHelp(task: TaskRef) {
  await updateSchedulingHelp(task, "handled");
}
