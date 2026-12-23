// Review → Insights: numbers behind the charts. Pure functions over tasks, history and journals.
import { addDays, daysBetween, ymd } from './dates';
import { completionTime, type HistoryEvent } from './history';
import { dayState, SMALL, startOf, type DayLog, type Habit } from './habits';
import { derivePipeline, isSnoozed, SIZE_LABEL } from './round3';
import type { Task } from './types';

export interface DayPoint {
  date: string;
  done: number;
  minutes: number;
}

const createdTime = (ev: HistoryEvent[]) => ev.find((e) => e.type === 'created')?.t ?? null;

/** Tasks finished per day over the last `days` days (oldest first). */
export function doneByDay(tasks: Task[], logs: Map<string, HistoryEvent[]>, days: number, now = new Date()): DayPoint[] {
  const out = Array.from({ length: days }, (_, i) => ({ date: ymd(addDays(now, i - days + 1)), done: 0, minutes: 0 }));
  const by = new Map(out.map((d) => [d.date, d] as const));
  for (const t of tasks) {
    if (t.status !== 'done') continue;
    const c = completionTime(t, logs.get(t.id));
    const slot = c ? by.get(ymd(c)) : undefined;
    if (!slot) continue;
    slot.done++;
    slot.minutes += t.estimated_minutes;
  }
  return out;
}

/** Per week (Monday start): tasks added vs finished, for the last `weeks` weeks. */
export function addedVsDone(tasks: Task[], logs: Map<string, HistoryEvent[]>, weeks: number, now = new Date()): { week: string; added: number; done: number }[] {
  const monday = (d: Date) => addDays(d, -((d.getDay() + 6) % 7));
  const first = monday(addDays(now, -7 * (weeks - 1)));
  const out = Array.from({ length: weeks }, (_, i) => ({ week: ymd(addDays(first, i * 7)), added: 0, done: 0 }));
  const idx = (d: Date) => Math.floor(daysBetween(first, d) / 7);
  for (const t of tasks) {
    const ev = logs.get(t.id) ?? [];
    const a = createdTime(ev);
    if (a) {
      const i = idx(new Date(a));
      if (i >= 0 && i < weeks) out[i].added++;
    }
    if (t.status === 'done') {
      const c = completionTime(t, ev);
      const i = c ? idx(c) : -1;
      if (i >= 0 && i < weeks) out[i].done++;
    }
  }
  return out;
}

/** Where the time went: finished tasks by project (estimated minutes), biggest first. */
export function byProject(tasks: Task[], logs: Map<string, HistoryEvent[]>, days: number, now = new Date()): { name: string; minutes: number; count: number }[] {
  const since = addDays(now, -days + 1);
  since.setHours(0, 0, 0, 0);
  const m = new Map<string, { minutes: number; count: number }>();
  for (const t of tasks) {
    if (t.status !== 'done') continue;
    const c = completionTime(t, logs.get(t.id));
    if (!c || c < since) continue;
    const name = t.project || 'Inbox';
    const x = m.get(name) ?? { minutes: 0, count: 0 };
    x.minutes += t.estimated_minutes;
    x.count++;
    m.set(name, x);
  }
  return [...m.entries()].map(([name, v]) => ({ name, ...v })).sort((a, b) => b.minutes - a.minutes);
}

/** When you get things done: completions by hour of day and by weekday (Mon first). */
export function rhythm(tasks: Task[], logs: Map<string, HistoryEvent[]>, days: number, now = new Date()): { hours: number[]; weekdays: number[] } {
  const since = addDays(now, -days + 1);
  since.setHours(0, 0, 0, 0);
  const hours = Array<number>(24).fill(0);
  const weekdays = Array<number>(7).fill(0);
  for (const t of tasks) {
    if (t.status !== 'done') continue;
    const c = completionTime(t, logs.get(t.id));
    if (!c || c < since) continue;
    hours[c.getHours()]++;
    weekdays[(c.getDay() + 6) % 7]++;
  }
  return { hours, weekdays };
}

/** What's open right now, by where it sits. */
export function openBreakdown(tasks: Task[], now = new Date()): { label: string; count: number }[] {
  const open = tasks.filter((t) => t.status !== 'done');
  const ids = new Set(open.map((t) => t.id));
  const today = ymd(now);
  const c = { Overdue: 0, Today: 0, Inbox: 0, Later: 0, Waiting: 0, Snoozed: 0 };
  for (const t of open) {
    if (isSnoozed(t, now)) c.Snoozed++;
    else if (t.due_date && t.due_date < today) c.Overdue++;
    else {
      const s = derivePipeline(t, ids, now);
      if (s === 'today') c.Today++;
      else if (s === 'blocked' || t.tags.includes('waiting')) c.Waiting++;
      else if (s === 'inbox') c.Inbox++;
      else c.Later++;
    }
  }
  return Object.entries(c).map(([label, count]) => ({ label, count }));
}

/** Open work by size (XS…XL) with total minutes. */
export function sizeMix(tasks: Task[]): { label: string; count: number; minutes: number }[] {
  const out = new Map<string, { count: number; minutes: number }>(Object.values(SIZE_LABEL).map((l) => [l, { count: 0, minutes: 0 }]));
  for (const t of tasks) {
    if (t.status === 'done') continue;
    const l = SIZE_LABEL[t.estimated_minutes] ?? 'M';
    const x = out.get(l)!;
    x.count++;
    x.minutes += t.estimated_minutes;
  }
  return [...out.entries()].map(([label, v]) => ({ label, ...v }));
}

/** Habit hit rate over the last `days` scheduled days (0..1), and the days hit. */
export function habitRates(habits: Habit[], logs: Map<string, DayLog>, days: number, now = new Date()): { habit: Habit; rate: number; hit: number; scheduled: number }[] {
  return habits.map((h) => {
    let hit = 0;
    let scheduled = 0;
    let running = 0;
    const from = startOf(h, logs);
    for (let i = 0; i < days; i++) {
      const date = ymd(addDays(now, -i));
      if (from && date < from) break;
      const v = logs.get(date)?.habits[h.id];
      const state = dayState(h, date, v);
      if (state === 'rest' || (state === 'missed' && i === 0)) continue; // rested on purpose; or today isn't over
      running++;
      if (state === 'done' || v === SMALL) hit++;
      if (state !== 'off') scheduled++;
    }
    // "3 times a week": out of that many, not out of every day.
    if (h.perWeek) scheduled = Math.max(hit, Math.round((running / 7) * h.perWeek));
    return { habit: h, rate: scheduled ? hit / scheduled : 0, hit, scheduled };
  });
}

/** Headline numbers for a range. */
export function rangeTotals(points: DayPoint[]): { done: number; hours: number; perDay: number; best: DayPoint | null } {
  const done = points.reduce((s, p) => s + p.done, 0);
  const minutes = points.reduce((s, p) => s + p.minutes, 0);
  const best = points.reduce<DayPoint | null>((b, p) => (p.done > (b?.done ?? 0) ? p : b), null);
  return { done, hours: Math.round(minutes / 6) / 10, perDay: Math.round((done / Math.max(1, points.length)) * 10) / 10, best };
}
