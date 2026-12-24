// Ordering and grouping for List, Board and Calendar views (spec §4).
import { STATUSES, type Status, type Task } from './types';

export const isQuickWin = (t: Task) => t.estimated_minutes <= 5;
export const isDeepWork = (t: Task) => t.estimated_minutes >= 60;

/** Urgency descending, then estimated minutes ascending, then title. */
export function compareTasks(a: Task, b: Task): number {
  if (a.urgency_score !== b.urgency_score) return b.urgency_score - a.urgency_score;
  if (a.estimated_minutes !== b.estimated_minutes) return a.estimated_minutes - b.estimated_minutes;
  return a.title.localeCompare(b.title);
}

/** List view: Quick Wins pinned on top, the rest below; done tasks hidden. */
export function listView(tasks: Task[]): { quick: Task[]; rest: Task[] } {
  const open = tasks.filter((t) => t.status !== 'done').sort(compareTasks);
  return { quick: open.filter(isQuickWin), rest: open.filter((t) => !isQuickWin(t)) };
}

export function boardColumns(tasks: Task[]): Record<Status, Task[]> {
  const cols = Object.fromEntries(STATUSES.map((s) => [s, [] as Task[]])) as Record<Status, Task[]>;
  for (const t of tasks) cols[t.status].push(t);
  for (const s of STATUSES) cols[s].sort(compareTasks);
  return cols;
}

export function withDueDates(tasks: Task[]): Task[] {
  return tasks.filter((t) => t.due_date);
}

/** Tray menu: top 3 open quick wins. */
export function topQuickWins(tasks: Task[], n = 3): Task[] {
  return listView(tasks).quick.slice(0, n);
}

export function projectsOf(tasks: Task[], folders: string[] = []): string[] {
  const fromFolders = folders
    .map((f) => f.replace(/^\/+/, ''))
    .filter((f) => !/^(inbox_drops|drop_folder|incubator|templates|journals|events|private_notes)(\/|$)|^[_.]/i.test(f))
    .map((f) => (f.toLowerCase().startsWith('projects/') ? f.slice(9) : f.toLowerCase() === 'projects' ? '' : f))
    .filter(Boolean);
  const set = new Set(['Inbox', ...fromFolders, ...tasks.map((t) => t.project)]);
  for (const x of [...set]) if (/^(inbox_drops|drop_folder|incubator|templates|journals|events|private_notes)(\/|$)/i.test(x) || x.startsWith('_')) set.delete(x);
  return [...set].sort((a, b) => (a === 'Inbox' ? -1 : b === 'Inbox' ? 1 : a.localeCompare(b)));
}

export function subtaskProgress(t: Task): { done: number; total: number } {
  return { done: t.subtasks.filter((s) => s.done).length, total: t.subtasks.length };
}
