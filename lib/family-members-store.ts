"use client";

import { useSyncExternalStore } from "react";
import { familyProfile } from "@/lib/family-demo-config";

export type FamilyMember = { id: string; name: string; relationship: string; email: string };
const key = "tandem-demo-family-members";
const eventName = "tandem-family-members-changed";
const initial = JSON.stringify([{ id: "lisa", name: familyProfile.name, relationship: familyProfile.relationship, email: familyProfile.email }]);
let memory = initial;
function snapshot() {
  try { return localStorage.getItem(key) ?? memory; } catch { return memory; }
}
function parse(value: string): FamilyMember[] {
  try {
    const result: unknown = JSON.parse(value);
    if (Array.isArray(result)) return result.filter((item): item is FamilyMember => Boolean(item && typeof item.id === "string" && typeof item.name === "string" && typeof item.email === "string" && typeof item.relationship === "string"));
  } catch { /* Use the configured demo member for invalid data. */ }
  return JSON.parse(initial);
}
function subscribe(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener(eventName, callback);
  return () => { window.removeEventListener("storage", callback); window.removeEventListener(eventName, callback); };
}
export function getFamilyMembers() { return parse(snapshot()); }
export function useFamilyMembers() { return parse(useSyncExternalStore(subscribe, snapshot, () => initial)); }
export function saveFamilyMembers(members: FamilyMember[]) {
  memory = JSON.stringify(members);
  try { localStorage.setItem(key, memory); } catch { /* Keep this demo usable in memory. */ }
  window.dispatchEvent(new Event(eventName));
}
