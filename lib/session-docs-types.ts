export type ManagedDocScope = "session" | "project" | "global";

export type SessionDocKind = "task" | "plan" | "session";

export interface TaskChecklistItem {
  index: number;
  text: string;
  done: boolean;
  inProgress: boolean;
}

export interface TaskProgress {
  done: number;
  total: number;
  pct: number;
}

export interface ManagedDocItem {
  id: string;
  name: string;
  scope: ManagedDocScope;
  badge: string;
  subtitle: string;
  content: string;
  exists: boolean;
  editable: boolean;
  updatedAt: string | null;
  taskProgress?: TaskProgress;
}

export interface DocsSnapshot {
  ok: boolean;
  sessionDocs: ManagedDocItem[];
  projectDocs: ManagedDocItem[];
  globalDocs: ManagedDocItem[];
  canCreateBitterMd: boolean;
}

const CHECKBOX_RE = /^(\s*[-*]\s+)\[([ xX/])\]\s+(.+)$/;

export function parseTaskChecklist(markdown: string): TaskChecklistItem[] {
  const items: TaskChecklistItem[] = [];
  const lines = (markdown || "").split(/\r?\n/);
  let index = 0;
  for (const line of lines) {
    const match = line.match(CHECKBOX_RE);
    if (!match) continue;
    const mark = match[2];
    const text = match[3].trim();
    if (!text) continue;
    items.push({
      index,
      text,
      done: mark === "x" || mark === "X",
      inProgress: mark === "/",
    });
    index += 1;
  }
  return items;
}

export function computeTaskProgress(markdown: string): TaskProgress {
  const items = parseTaskChecklist(markdown);
  const total = items.length;
  const done = items.filter((item) => item.done).length;
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  return { done, total, pct };
}
