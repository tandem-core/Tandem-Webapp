export type ActionItem = {
  id: string;
  title: string;
  detail: string;
  dueBy: string | null;
  approximate: boolean;
  when: string | null;
  visitTitle: string;
  recordedAt: string;
  visitHref: string;
};

export type SavedActionItem = ActionItem & {
  visitSlug: string;
  itemId: string;
  completed: boolean;
};
