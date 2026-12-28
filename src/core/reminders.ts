// Reminders (A20). `reminder` is an absolute local time or an offset from the task's time.
import { lengthOf } from './timers';
import { at, ymd } from './dates';
import { partAt, partReminderAt, whenLabel } from './dayparts';
import type { Task } from './types';

type Remindable = Pick<Task, 'reminder' | 'due_date' | 'due_time' | 'status'> & Partial<Pick<Task, 'id' | 'due_part'>>;

const ABS = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/;
const OFF = /^(-?\d+)\s*(m|h)?$/i;

export function parseOffset(r: string): number | null {
  const m = OFF.exec(r.trim());
  if (!m) return null;
  return +m[1] * (m[2]?.toLowerCase() === 'h' ? 60 : 1);
}

/**
 * When this task's reminder fires, or null. With no explicit reminder, tasks with a time or a part of the day use the default
 * offset (minutes before; null = off). Done tasks never remind.
 */
export function reminderAt(t: Remindable, defaultBefore: number | null = 10): Date | null {
  if (t.status === 'done') return null;
  const r = t.reminder?.trim();
  if (r) {
    if (r.toLowerCase() === 'off') return null;
    const abs = ABS.exec(r);
    if (abs) return at(abs[1], `${abs[2]}:${abs[3]}`);
    const off = parseOffset(r);
    if (off === null || !t.due_date) return null;
    const base = !t.due_time && t.due_part ? partAt(t.due_date, t.due_part) : at(t.due_date, t.due_time ?? '09:00');
    return new Date(base.getTime() + off * 60_000);
  }
  if (defaultBefore === null || !t.due_date) return null;
  if (!t.due_time) return t.due_part ? partReminderAt(t, defaultBefore) : null;
  return new Date(at(t.due_date, t.due_time).getTime() - defaultBefore * 60_000);
}

export const absReminder = (d: Date) => `${ymd(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

export interface ReminderItem {
  id: string;
  path: string;
  title: string;
  at: number;
  body: string;
}

/** Reminders due between now−grace and now+horizon, soonest first. */
export function upcomingReminders(tasks: Task[], now = new Date(), opts: { defaultBefore?: number | null; horizonMs?: number; graceMs?: number } = {}): ReminderItem[] {
  const horizon = opts.horizonMs ?? 8 * 86_400_000;
  const grace = opts.graceMs ?? 0;
  const out: ReminderItem[] = [];
  for (const t of tasks) {
    const d = reminderAt(t, opts.defaultBefore === undefined ? 10 : opts.defaultBefore);
    if (!d) continue;
    const ms = d.getTime();
    if (ms < now.getTime() - grace || ms > now.getTime() + horizon) continue;
    const when = whenLabel(t) ? `${t.due_date === ymd(now) ? 'Today' : t.due_date} ${whenLabel(t)}` : (t.due_date ?? '');
    out.push({ id: t.id, path: t.path, title: t.title, at: ms, body: [when, `${lengthOf(t)} min`, t.project].filter(Boolean).join(' · ') });
  }
  return out.sort((a, b) => a.at - b.at);
}

/** Quick picks in task details. */
export function reminderPicks(now = new Date()): { label: string; value: string }[] {
  const inHour = new Date(now.getTime() + 3_600_000);
  inHour.setMinutes(Math.ceil(inHour.getMinutes() / 5) * 5, 0, 0);
  const evening = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 18, 0);
  const tomorrow9 = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0);
  const picks = [{ label: 'In 1 hour', value: absReminder(inHour) }];
  if (evening > now) picks.push({ label: 'This evening (18:00)', value: absReminder(evening) });
  picks.push({ label: 'Tomorrow 09:00', value: absReminder(tomorrow9) }, { label: 'At the task’s time', value: '0' }, { label: '10 min before', value: '-10m' });
  return picks;
}

export function describeReminder(t: Remindable, defaultBefore: number | null): string {
  const d = reminderAt(t, defaultBefore);
  if (!d) return '';
  const today = ymd(new Date());
  const time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return ymd(d) === today ? time : `${d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })} ${time}`;
}
