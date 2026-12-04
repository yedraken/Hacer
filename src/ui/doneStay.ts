// "Keep done tasks visible, crossed out": which finished tasks stay in their list.
import { completionTime, type HistoryEvent, type Task } from '../core';
import type { AppSettings } from '../app/settings';

export function doneVisible(t: Task, logs: Map<string, HistoryEvent[]>, s: AppSettings, now = new Date()): boolean {
  if (t.status !== 'done' || s.doneStay === 'hide') return false;
  const c = completionTime(t, logs.get(t.id));
  if (!c) return false;
  if (s.doneStay === 'day') return c.toDateString() === now.toDateString();
  return c.getTime() > (s.doneClearedAt || 0);
}

/** Finished tasks that belong to a list, newest first (shown under the open ones). */
export function doneFor(tasks: Task[], logs: Map<string, HistoryEvent[]>, s: AppSettings, belongs: (t: Task) => boolean): Task[] {
  return tasks
    .filter((t) => belongs(t) && doneVisible(t, logs, s))
    .sort((a, b) => (completionTime(b, logs.get(b.id))?.getTime() ?? 0) - (completionTime(a, logs.get(a.id))?.getTime() ?? 0));
}
