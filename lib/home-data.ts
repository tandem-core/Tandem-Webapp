import type { SavedActionItem } from "@/lib/action-items";

export type HomeVisit = {
  conversation: { id: string; sourceId: string; title: string; recordedAt: string };
  summary: string;
};

export type HomeData = {
  owner: { name: string };
  homeVisits: HomeVisit[];
  actionItems: SavedActionItem[];
};
