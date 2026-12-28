// Task history (§7.2, D3): one append-only /_history/<task id>.jsonl per task; merge = union of lines.
// Also the numbers built on it: weekly review stats and project metrics (§8).
import { lengthOf } from './timers';
import { addDays, daysBetween, ymd } from './dates';
import { HISTORY, type Task } from './types';

export type HistoryType = 'created' | 'triaged' | 'edited' | 'status' | 'today' | 'calendar' | 'moved' | 'deleted' | 'restored' | 'completed' | 'reopened' | 'delegated' | 'merged' | 'snoozed' | 'focus' | 'took' | 'kept';

export interface HistoryEvent {
  t: number; // epoch ms
  type: HistoryType;
  /** created: typed | voice | share | …; triaged: rule | offline | <provider> */
  via?: string;
  /** edited: field → [old, new] */
  fields?: Record<string, [unknown, unknown]>;
  from?: string;
  to?: string;
  note?: string;
  /** Focus timer, or your answer to "how long did it take?": minutes actually spent. */
  minutes?: number;
  dev?: string;
}

export const historyPath = (id: string) => `/${HISTORY}/${id.replace(/[^0-9A-Za-z-]/g, '')}.jsonl`;
export const isHistoryPath = (p: string) => p.toLowerCase().startsWith(`/${HISTORY.toLowerCase()}/`) && p.toLowerCase().endsWith('.jsonl');
export const idFromHistoryPath = (p: string) => p.split('/').pop()!.replace(/\.jsonl$/i, '');

export function parseLog(content: string): HistoryEvent[] {
  const out: HistoryEvent[] = [];
  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as HistoryEvent;
      if (typeof e.t === 'number' && typeof e.type === 'string') out.push(e);
    } catch {
      /* skip a torn line */
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

export const appendLine = (content: string, e: HistoryEvent) => (content && !content.endsWith('\n') ? content + '\n' : content) + JSON.stringify(e) + '\n';

/** Union of both sides' lines, sorted by time (sync conflict rule). */
export function mergeLogs(a: string, b: string): string {
  const seen = new Set<string>();
  const lines: { t: number; s: string }[] = [];
  for (const line of `${a}\n${b}`.split('\n')) {
    const s = line.trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    try {
      lines.push({ t: (JSON.parse(s) as HistoryEvent).t ?? 0, s });
    } catch {
      /* drop */
    }
  }
  return lines.sort((x, y) => x.t - y.t).map((x) => x.s).join('\n') + (lines.length ? '\n' : '');
}

/** Field changes between two versions of a task, for an "edited" entry. */
export function diffTask(a: Task, b: Task): Record<string, [unknown, unknown]> {
  const keys: (keyof Task)[] = ['title', 'estimated_minutes', 'urgency_score', 'category', 'tags', 'start_date', 'due_date', 'due_week', 'due_time', 'due_part', 'duration', 'timer', 'energy_level', 'recurrence', 'reminder', 'assignee', 'notes'];
  const out: Record<string, [unknown, unknown]> = {};
  const val = (t: Task, k: keyof Task) => (k === 'timer' ? !!t.timer : (t[k] ?? null));
  for (const k of keys) if (JSON.stringify(val(a, k)) !== JSON.stringify(val(b, k))) out[k] = [val(a, k), val(b, k)];
  if (JSON.stringify(a.subtasks) !== JSON.stringify(b.subtasks)) out.steps = [a.subtasks.length, b.subtasks.length];
  return out;
}

export function describeEvent(e: HistoryEvent): string {
  switch (e.type) {
    case 'created':
      return `Created${e.via ? ` (${e.via})` : ''}`;
    case 'triaged':
      return `Sorted by ${e.via ?? 'rules'}`;
    case 'edited':
      return `Changed ${Object.keys(e.fields ?? {}).map((k) => (k === 'due_part' ? 'part of the day' : k === 'duration' ? 'length' : k.replace(/_/g, ' '))).join(', ') || 'details'}`;
    case 'status':
      return `Status ${e.from ?? '?'} → ${e.to ?? '?'}`;
    case 'today':
      return 'Added to Today';
    case 'calendar':
      return e.note ?? 'Added to calendar';
    case 'moved':
      return `Moved ${e.from ?? ''} → ${e.to ?? ''}`.trim();
    case 'deleted':
      return 'Deleted';
    case 'restored':
      return 'Restored';
    case 'completed':
      return 'Completed';
    case 'reopened':
      return 'Reopened';
    case 'delegated':
      return `Delegated${e.to ? ` to ${e.to}` : ''}`;
    case 'merged':
      return `Merged into ${e.to ?? 'another task'}`;
    case 'snoozed':
      return `Snoozed${e.to ? ` to ${e.to}` : ''}`;
    case 'focus':
      return `Focused ${e.minutes ?? 0} min`;
    case 'took':
      return `Took ${e.minutes ?? 0} min`;
    case 'kept':
      return e.note ?? 'Decided to keep it';
  }
}

/** Last time you touched the task (edit, reschedule, step, status), for decay. */
export function lastTouched(events: HistoryEvent[]): Date | null {
  const e = [...events].reverse().find((x) => x.type !== 'focus' && x.type !== 'took');
  return e ? new Date(e.t) : null;
}

export function completionTime(t: Task, events: HistoryEvent[] = []): Date | null {
  if (t.completed_at) {
    const d = new Date(t.completed_at);
    if (!Number.isNaN(d.getTime())) return d;
  }
  const e = [...events].reverse().find((x) => x.type === 'completed' || (x.type === 'status' && x.to === 'done'));
  return e ? new Date(e.t) : null;
}

/** Minutes a finished task really took: what you said, else the focus timer, else "doing" → done. */
export function timeSpent(events: HistoryEvent[]): number | null {
  const said = [...events].reverse().find((e) => e.type === 'took' && e.minutes);
  if (said) return said.minutes!;
  const focus = events.filter((e) => e.type === 'focus').reduce((s, e) => s + (e.minutes ?? 0), 0);
  if (focus > 0) return focus;
  let end = -1;
  events.forEach((e, i) => e.type === 'completed' && (end = i));
  const start = [...events.slice(0, Math.max(0, end))].reverse().find((e) => e.type === 'status');
  if (end < 0 || start?.to !== 'doing') return null;
  const mins = Math.round((events[end].t - start.t) / 60_000);
  // Seconds is a tidy-up, and half a day means it was left on "doing".
  return mins >= 2 && mins <= 240 ? mins : null;
}

// ---------- Review: this week (§8.1) ----------

export interface WeekStats {
  days: { date: string; done: number; quick: number }[];
  done: number;
  minutes: number;
  streak: number;
  accuracy: { estimate: number; actual: number } | null;
}

export function weekStats(tasks: Task[], logs: Map<string, HistoryEvent[]>, now = new Date()): WeekStats {
  const days = Array.from({ length: 7 }, (_, i) => ({ date: ymd(addDays(now, i - 6)), done: 0, quick: 0 }));
  const byDate = new Map(days.map((d) => [d.date, d] as const));
  const doneDays = new Set<string>();
  let minutes = 0;
  const est: number[] = [];
  const act: number[] = [];
  for (const t of tasks) {
    const ev = logs.get(t.id) ?? [];
    const c = completionTime(t, ev);
    if (!c) continue;
    const d = ymd(c);
    doneDays.add(d);
    const slot = byDate.get(d);
    if (slot && t.status === 'done') {
      slot.done++;
      if (t.estimated_minutes <= 5) slot.quick++;
      minutes += t.estimated_minutes;
    }
    const spent = t.status === 'done' ? timeSpent(ev) : null;
    if (spent) {
      est.push(t.estimated_minutes);
      act.push(spent);
    }
  }
  let streak = 0;
  for (let i = 0; i < 365; i++) {
    const d = ymd(addDays(now, -i));
    if (doneDays.has(d)) streak++;
    else if (i > 0) break;
  }
  const avg = (xs: number[]) => Math.round(xs.reduce((s, x) => s + x, 0) / xs.length);
  return { days, done: days.reduce((s, d) => s + d.done, 0), minutes, streak, accuracy: est.length >= 3 ? { estimate: avg(est), actual: avg(act) } : null };
}

// ---------- Project metrics (§8.2) ----------

export interface ProjectMetrics {
  project: string;
  done: number;
  open: number;
  progress: number; // 0..1
  remainingMinutes: number;
  pacePerWeek: number;
  forecast: string | null; // YYYY-MM-DD
  burndown: { date: string; open: number }[];
  stuckDays: number | null;
  goal: { date: string; onTrack: boolean; weeksBehind: number } | null;
}

export function projectMetrics(project: string, tasks: Task[], logs: Map<string, HistoryEvent[]>, now = new Date(), goalDate: string | null = null): ProjectMetrics {
  const mine = tasks.filter((t) => t.project === project);
  const done = mine.filter((t) => t.status === 'done');
  const open = mine.filter((t) => t.status !== 'done');
  const completions = done.map((t) => completionTime(t, logs.get(t.id))).filter((d): d is Date => !!d);
  const fourWeeksAgo = addDays(now, -28);
  const recent = completions.filter((d) => d >= fourWeeksAgo).length;
  const firstSeen = mine.map((t) => logs.get(t.id)?.[0]?.t).filter((x): x is number => !!x);
  const dataWeeks = firstSeen.length ? daysBetween(new Date(Math.min(...firstSeen)), now) / 7 : 0;
  const pace = recent / 4;
  let forecast: string | null = null;
  if (pace > 0 && dataWeeks >= 3 && open.length) forecast = ymd(addDays(now, Math.ceil((open.length / pace) * 7)));
  const last = completions.length ? new Date(Math.max(...completions.map((d) => d.getTime()))) : null;
  // Burn-down: open count at the end of each of the last 8 weeks.
  const burndown: { date: string; open: number }[] = [];
  for (let w = 7; w >= 0; w--) {
    const end = addDays(now, -w * 7);
    const created = mine.filter((t) => {
      const f = logs.get(t.id)?.[0]?.t;
      return f === undefined || f <= end.getTime();
    });
    const closed = created.filter((t) => {
      const c = completionTime(t, logs.get(t.id));
      return c && c <= end;
    });
    burndown.push({ date: ymd(end), open: created.length - closed.length });
  }
  let goal: ProjectMetrics['goal'] = null;
  if (goalDate && forecast) {
    const behind = daysBetween(new Date(goalDate), new Date(forecast));
    goal = { date: goalDate, onTrack: behind <= 0, weeksBehind: Math.max(0, Math.ceil(behind / 7)) };
  } else if (goalDate) goal = { date: goalDate, onTrack: true, weeksBehind: 0 };
  return {
    project,
    done: done.length,
    open: open.length,
    progress: mine.length ? done.length / mine.length : 0,
    remainingMinutes: open.reduce((s, t) => s + lengthOf(t), 0),
    pacePerWeek: Math.round(pace * 10) / 10,
    forecast,
    burndown,
    stuckDays: last ? daysBetween(last, now) : open.length ? null : null,
    goal,
  };
}
