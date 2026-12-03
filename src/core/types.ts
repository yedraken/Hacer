// Task model. A task IS a Markdown file with YAML frontmatter (spec §2).

export const CATEGORIES = ['Work', 'Home', 'Admin', 'Errands', 'Learning'] as const;
export type Category = (typeof CATEGORIES)[number];

export const MINUTES = [5, 15, 30, 60, 120] as const;
export type Minutes = (typeof MINUTES)[number];

export const STATUSES = ['todo', 'doing', 'done'] as const;
export type Status = (typeof STATUSES)[number];

/** The exact frontmatter keys, in file order. */
export interface TaskMeta {
  id: string;
  title: string;
  status: Status;
  estimated_minutes: Minutes;
  urgency_score: number; // 1–5
  category: Category;
  tags: string[];
  due_date: string | null; // YYYY-MM-DD
  assignee: string;
}

export interface SubTask {
  text: string;
  done: boolean;
}

/** A parsed task file. `path` is relative to the app root, e.g. "/Inbox/Call Dave.md". */
export interface Task extends TaskMeta {
  path: string;
  project: string; // folder path without slashes at the ends, e.g. "Inbox" or "Work/Clients"
  notes: string; // body without checklist lines
  subtasks: SubTask[];
}

export interface TriageResult {
  estimated_minutes: Minutes;
  category: Category;
  urgency_score: number;
  tags: string[];
}

export type Source = 'typed' | 'voice' | 'share' | 'hotkey' | 'drop';

export const INBOX = 'Inbox';
export const DROPS = 'Inbox_Drops';
export const MAX_TITLE = 280;
