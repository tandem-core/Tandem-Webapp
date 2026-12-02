import type { SavedActionItem } from "@/lib/action-items";

export type FamilyActionItemsData = {
  sharedVisits: { conversation: { sourceId: string; title: string; recordedAt: string } }[];
  sharedActionItems: SavedActionItem[];
};
