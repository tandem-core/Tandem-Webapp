"use client";

import { getFamilyMembers } from "@/lib/family-members-store";
import { currentSharedSources, removeVisitAccess, shareVisitWithFamily } from "@/lib/visit-requests";

const key = "tandem-demo-visit-recipients";
let memory = "{}";
function read(): Record<string, string[]> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? memory);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).filter(([, ids]) => Array.isArray(ids) && ids.every((id) => typeof id === "string")));
    }
  } catch { /* No saved recipient selection. */ }
  return {};
}
function save(shares: Record<string, string[]>) {
  memory = JSON.stringify(shares);
  try { localStorage.setItem(key, memory); } catch { /* Retain browser-local demo state in memory. */ }
  window.dispatchEvent(new Event("tandem-visit-recipients-changed"));
}
export function sharedVisitMemberIds(sourceId: string) {
  const others = (read()[sourceId] ?? []).filter((id) => id !== "lisa");
  return currentSharedSources().includes(sourceId) ? [...others, "lisa"] : others;
}
export function shareVisitWithMembers(sourceId: string, memberIds: string[]) {
  const members = getFamilyMembers();
  if (!sourceId || !memberIds.length || memberIds.some((id) => !members.some((member) => member.id === id))) throw new Error("Choose a listed family member.");
  const shares = read();
  shares[sourceId] = [...new Set([...sharedVisitMemberIds(sourceId), ...memberIds])];
  save(shares);
  if (memberIds.includes("lisa")) shareVisitWithFamily(sourceId);
}
export function removeMemberVisitAccess(sourceId: string, memberId: string) {
  const shares = read();
  shares[sourceId] = sharedVisitMemberIds(sourceId).filter((id) => id !== memberId);
  save(shares);
  if (memberId === "lisa") removeVisitAccess(sourceId);
}
