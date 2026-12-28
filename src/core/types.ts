// Task model. A task IS a Markdown file with YAML frontmatter (spec §2).

import type { DayPart } from './dayparts';

export const CATEGORIES = ['Work', 'Home', 'Admin', 'Errands', 'Learning'] as const;
export type Category = string;

export const MINUTES = [5, 15, 30, 60, 120] as const;
export type Minutes = (typeof MINUTES)[number];

export const STATUSES = ['todo', 'doing', 'done'] as const;
export type Status = (typeof STATUSES)[number];

export const ENERGY = ['low', 'medium', 'high'] as const;
export type Energy = (typeof ENERGY)[number];

/** The spec's frontmatter keys, in file order, plus the optional schema-v3 keys (written only when set). */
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
  // ---- schema v3 (optional; absent keys are not written) ----
  /** Optional defer/start date ("YYYY-MM-DD"): hidden from Today/Inbox until this date. */
  start_date?: string | null;
  /** Flexible week target without a specific day ("YYYY-Www", Mon–Sun, e.g. "2026-W51"). */
  due_week?: string | null;
  energy_level?: Energy | null;
  /** daily | weekdays | weekly | monthly | weekly:mon,thu | every:3d | every:2w | monthly:15 | after:14d | after:2w | after:1mo */
  recurrence?: string | null;
  /** "16:45" */
  due_time?: string | null;
  /** Exact length in minutes when it isn't one of the sizes (45); estimated_minutes is then the nearest one. */
  duration?: number | null;
  /** Starts by itself at its time, counts down and goes off (see core/timers.ts). */
  timer?: boolean;
  /** Instead of due_time: morning | lunch | afternoon | end_of_work | evening | tonight | end_of_day | before_bed */
  due_part?: DayPart | null;
  /** Absolute local "2026-12-04T16:30", or an offset from the task's time: "-15m", "-1h", "0". */
  reminder?: string | null;
  /** Manual order key (fractional index). */
  rank?: string | null;
  /** "google/primary/abc123" or "android/7/4411" */
  calendar_event?: string | null;
  /** ISO date-time of completion. */
  completed_at?: string | null;
  // ---- round 3 ----
  /** S19 mirror for other tools: inbox | today | blocked | later | done (D18). */
  pipeline_state?: PipelineState | null;
  /** S19 status wheel: "Left voicemail". */
  custom_status?: string | null;
  /** S22: hidden until this moment (ISO with offset). */
  snoozed_until?: string | null;
  /** S24: ids of tasks that must be done first. */
  blocked_by?: string[];
  /** S23 clean slate. */
  failed_execution?: boolean;
  /** S24: morning | afternoon | evening, only when set by hand (D23). */
  optimal_time?: 'morning' | 'afternoon' | 'evening' | null;
  /** S20 */
  chips?: Chip[];
}

export const PIPELINE = ['inbox', 'today', 'blocked', 'later', 'done'] as const;
export type PipelineState = (typeof PIPELINE)[number];

export type ChipType = 'contact' | 'meeting' | 'file' | 'url' | 'place';
export interface Chip {
  type: ChipType;
  name: string;
  uri: string;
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
  /** Raw YAML lines of keys we don't know (kept as they are when the file is rewritten). */
  extra?: string[];
}

export interface TriageResult {
  estimated_minutes: Minutes;
  category: Category;
  urgency_score: number;
  tags: string[];
  energy_level?: Energy | null;
  /** A21 layer 2 from the AI: always a suggestion, never applied silently. */
  recurrence?: string | null;
}

export type Source = 'typed' | 'voice' | 'share' | 'hotkey' | 'drop' | 'widget' | 'tile' | 'notification' | 'wake' | 'import' | 'template' | 'recurrence' | 'assistant';

export const INBOX = 'Inbox';
export const DROPS = 'Inbox_Drops';
export const PROJECTS = 'Projects';
export const INCUBATOR = 'Incubator';
export const TEMPLATES = 'Templates';
export const TRASH = '_Trash';
export const HISTORY = '_history';
export const ARCHIVE = '_Archive';
export const IMPORTANT_TAG = 'important';
export const JOURNALS = 'Journals';
export const EVENTS = 'Events';
export const CONFIG = '_config';
export const ATTACHMENTS = '_attachments';
export const MAX_TITLE = 280;
