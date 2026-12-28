// Learning from what really happens: how long tasks take you, how much you get done in a day, what you
// keep putting off, and what still fits before bed. All worked out on the device from the task history.
import { lengthOf } from './timers';
import { addDays, daysBetween, ymd } from './dates';
import { clockOf, isDeadlinePart, partAt } from './dayparts';
import { completionTime, timeSpent, type HistoryEvent } from './history';
import { tokenize } from './normalize';
import { isDeferred, isOpen, isStarred, type CalendarBusy } from './planner';
import { isSnoozed } from './round3';
import { INCUBATOR, MINUTES, type Minutes, type Task } from './types';
import { compareTasks } from './views';

type Logs = Map<string, HistoryEvent[]>;

// ---------- how long it took ----------

export interface Sample {
  key: string;
  words: Set<string>;
  category: string;
  estimate: number;
  minutes: number;
  at: number;
}

const FILLER = new Set(['the', 'a', 'an', 'to', 'for', 'of', 'and', 'my', 'with', 'on', 'in', 'at', 'some', 'new', 'do', 'get', 'up']);
const wordsOf = (title: string) => new Set(tokenize(title).filter((w) => !FILLER.has(w) && !/^\d+$/.test(w)));
const keyOf = (title: string) => [...wordsOf(title)].sort().join(' ');

/** Every finished task whose real time is known, newest first. Pass archived tasks too. */
export function paceSamples(tasks: Task[], logs: Logs): Sample[] {
  const out: Sample[] = [];
  for (const t of tasks) {
    if (t.status !== 'done') continue;
    const events = logs.get(t.id);
    const minutes = events && timeSpent(events);
    if (!minutes) continue;
    out.push({ key: keyOf(t.title), words: wordsOf(t.title), category: t.category, estimate: t.estimated_minutes, minutes, at: completionTime(t, events)?.getTime() ?? 0 });
  }
  return out.sort((a, b) => b.at - a.at);
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export interface Pace {
  minutes: number;
  /** same = this very task before; similar = tasks worded like it; category = you run over (or under) on these. */
  basis: 'same' | 'similar' | 'category';
  n: number;
}

/** How long this usually takes you, or null when there isn't enough to go on. */
export function usualTime(t: Pick<Task, 'title' | 'category' | 'estimated_minutes'>, samples: Sample[]): Pace | null {
  const key = keyOf(t.title);
  const words = wordsOf(t.title);
  if (key) {
    const same = samples.filter((s) => s.key === key).slice(0, 5);
    if (same.length) return { minutes: Math.round(median(same.map((s) => s.minutes))), basis: 'same', n: same.length };
    const similar = samples
      .filter((s) => {
        const both = [...words].filter((w) => s.words.has(w)).length;
        return both > 0 && both / (words.size + s.words.size - both) >= 0.5;
      })
      .slice(0, 5);
    if (similar.length >= 2) return { minutes: Math.round(median(similar.map((s) => s.minutes))), basis: 'similar', n: similar.length };
  }
  const cat = samples.filter((s) => s.category === t.category).slice(0, 12);
  // Several different tasks, so one odd regular doesn't speak for them all.
  if (cat.length < 5 || new Set(cat.map((s) => s.key)).size < 4) return null;
  const ratio = Math.min(3, Math.max(0.5, median(cat.map((s) => s.minutes / s.estimate))));
  // Close enough to your guesses: nothing to say.
  return ratio > 0.8 && ratio < 1.25 ? null : { minutes: Math.round(t.estimated_minutes * ratio), basis: 'category', n: cat.length };
}

/** The nearest size the app uses (5, 15, 30, 60, 120). */
export const toSize = (minutes: number): Minutes => MINUTES.reduce((a, b) => (Math.abs(Math.log(b / minutes)) < Math.abs(Math.log(a / minutes)) ? b : a));

/** "45 min", "1 h 20", "2 h". */
export function spell(minutes: number): string {
  const m = Math.max(0, Math.round(minutes / 5) * 5);
  if (m < 60) return `${m} min`;
  return m % 60 ? `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}` : `${m / 60} h`;
}

// ---------- a day's worth ----------

/** Minutes of tasks you finish on a typical day (last 4 weeks), or null until there are 5 days to go on. */
export function typicalDay(tasks: Task[], logs: Logs, now = new Date()): number | null {
  const from = ymd(addDays(now, -28));
  const days = new Map<string, number>();
  for (const t of tasks) {
    if (t.status !== 'done') continue;
    const events = logs.get(t.id) ?? [];
    const at = completionTime(t, events);
    const day = at && ymd(at);
    if (!day || day < from || day >= ymd(now)) continue;
    days.set(day, (days.get(day) ?? 0) + (timeSpent(events) ?? lengthOf(t)));
  }
  return days.size >= 5 ? Math.round(median([...days.values()])) : null;
}

/** Minutes between now and `until` that no calendar event or timed task takes. */
export function minutesLeft(now: Date, until: Date, busy: CalendarBusy[], timed: { start: Date; minutes: number }[] = []): number {
  const blocks = [...busy.map((b) => [b.start.getTime(), b.end.getTime()]), ...timed.map((t) => [t.start.getTime(), t.start.getTime() + t.minutes * 60_000])]
    .map(([a, b]) => [Math.max(a, now.getTime()), Math.min(b, until.getTime())])
    .filter(([a, b]) => b > a)
    .sort((a, b) => a[0] - b[0]);
  let taken = 0;
  let end = 0;
  for (const [a, b] of blocks) {
    taken += Math.max(0, b - Math.max(a, end));
    end = Math.max(end, b);
  }
  return Math.max(0, Math.round((until.getTime() - now.getTime() - taken) / 60_000));
}

// ---------- the rest of today ----------

export interface DayPlanInput {
  tasks: Task[];
  locked: Set<string>;
  now: Date;
  /** When the day is over for you. */
  until: Date;
  busy: CalendarBusy[];
  minutesOf: (t: Task) => number;
  /** Tasks that fit on one day; later days with this many are skipped when moving things. */
  limit: number;
  /** A normal amount for the time that's left, when that's less than the clock says. */
  atMost?: number | null;
}

export interface DayPlan {
  left: number;
  /** Things to do today, in order. */
  keep: Task[];
  /** Doesn't fit: the day each would move to (null = repeats, so it stays). */
  wait: { task: Task; to: string | null }[];
}

const mustDo = (t: Task) => isDeadlinePart(t.due_part) || t.due_part === 'tonight' || !!t.due_time || t.urgency_score >= 5 || isStarred(t) || t.tags.includes('nag');

/** Still open and meant for today (or left over from before). */
export function openToday(tasks: Task[], locked: Set<string>, now: Date): Task[] {
  return tasks.filter((t) => isOpen(t) && !locked.has(t.path) && !isDeferred(t, now) && !isSnoozed(t, now) && t.due_date && t.due_date <= ymd(now) && !(t.tags.includes('event') && t.due_time));
}

/** What fits in the rest of today: deadlines and starred first, then by urgency; the rest can wait. */
export function planRest(p: DayPlanInput): DayPlan {
  const clock = minutesLeft(p.now, p.until, p.busy);
  const left = p.atMost != null ? Math.min(clock, p.atMost) : clock;
  const mine = openToday(p.tasks, p.locked, p.now);
  const must = mine.filter(mustDo).sort((a, b) => (clockOf(a) ?? '24:00').localeCompare(clockOf(b) ?? '24:00') || compareTasks(a, b));
  const rest = mine.filter((t) => !mustDo(t)).sort((a, b) => b.urgency_score - a.urgency_score || p.minutesOf(a) - p.minutesOf(b) || compareTasks(a, b));
  let used = must.reduce((s, t) => s + p.minutesOf(t), 0);
  const keep = [...must];
  const over: Task[] = [];
  // Leave some slack: evenings never go exactly to plan.
  for (const t of rest) {
    const m = p.minutesOf(t);
    if (used + m <= left * 0.85) {
      keep.push(t);
      used += m;
    } else over.push(t);
  }
  const load = new Map<string, number>();
  for (const t of p.tasks) if (isOpen(t) && t.due_date) load.set(t.due_date, (load.get(t.due_date) ?? 0) + 1);
  const wait = over.map((task) => ({ task, to: task.recurrence ? null : nextRoomyDay(load, p.limit, p.now) }));
  return { left, keep, wait };
}

/** The first day this week with room, counting what's put there as we go; tomorrow if they're all full. */
export function nextRoomyDay(load: Map<string, number>, limit: number, now: Date): string {
  const days = Array.from({ length: 7 }, (_, i) => ymd(addDays(now, i + 1)));
  const day = days.find((d) => (load.get(d) ?? 0) < limit) ?? days[0];
  load.set(day, (load.get(day) ?? 0) + 1);
  return day;
}

/** Today ends when you go to bed. */
export const bedtime = (now: Date): Date => partAt(ymd(now), 'before_bed');

/** Minutes of tasks finished today. */
export const doneToday = (tasks: Task[], logs: Logs, now: Date): number =>
  tasks.filter((t) => t.status === 'done' && completionTime(t, logs.get(t.id))?.toDateString() === now.toDateString()).reduce((s, t) => s + (timeSpent(logs.get(t.id) ?? []) ?? lengthOf(t)), 0);

/** Minutes left of a normal day for you, after what you've done today; null when there's not enough to go on. */
export const usualRoom = (typical: number | null, tasks: Task[], logs: Logs, now: Date): number | null => (typical === null ? null : Math.max(0, typical - doneToday(tasks, logs, now)));

export interface RestOfDay extends DayPlan {
  /** Minutes of everything still meant for today. */
  planned: number;
  until: Date;
  minutesOf: (t: Task) => number;
  /** `left` is what's left of a normal day for you, rather than the time until bed. */
  usual: boolean;
}

/** The same plan the evening card and "See what can wait" make, for the assistant. */
export function restOfDay(p: { tasks: Task[]; archived?: Task[]; logs: Logs; locked: Set<string>; busy: CalendarBusy[]; now: Date; evening: boolean; focusLimit: number; learn: boolean; relax?: number; keep?: string[]; move?: string[] }): RestOfDay {
  const all = p.learn ? [...p.tasks, ...(p.archived ?? [])] : [];
  const samples = paceSamples(all, p.logs);
  const minutesOf = (t: Task) => usualTime(t, samples)?.minutes ?? lengthOf(t);
  const until = bedtime(p.now);
  const limit = Math.max(3, p.focusLimit);
  const usually = p.evening ? null : usualRoom(typicalDay(all, p.logs, p.now), p.tasks, p.logs, p.now);
  const clock = minutesLeft(p.now, until, p.busy);
  const room = Math.max(0, Math.min(clock, usually ?? Infinity) - (p.relax ?? 0));
  const plan = planRest({ tasks: p.tasks, locked: p.locked, now: p.now, until, busy: p.busy, minutesOf, limit, atMost: room });
  const planned = [...plan.keep, ...plan.wait.map((w) => w.task)].reduce((s, t) => s + minutesOf(t), 0);
  // What was asked for by name comes before what would fit.
  const load = new Map<string, number>();
  for (const t of p.tasks) if (isOpen(t) && t.due_date) load.set(t.due_date, (load.get(t.due_date) ?? 0) + 1);
  for (const w of plan.wait) if (w.to) load.set(w.to, (load.get(w.to) ?? 0) + 1);
  const staying = plan.wait.filter((w) => p.keep?.includes(w.task.id)).map((w) => w.task);
  const going = plan.keep.filter((t) => p.move?.includes(t.id) && !p.keep?.includes(t.id));
  return {
    left: room,
    keep: [...plan.keep.filter((t) => !going.includes(t)), ...staying],
    wait: [...plan.wait.filter((w) => !staying.includes(w.task)), ...going.map((task) => ({ task, to: task.recurrence ? null : nextRoomyDay(load, limit, p.now) }))],
    planned,
    until,
    minutesOf,
    usual: usually !== null && usually < clock,
  };
}

// ---------- what you keep putting off ----------

/** Note on the history line written when a plan is undone. */
export const UNDONE = 'Plan undone';

/** Days on which this was put off (moved later, or back to no date) since you last made up your mind about it. */
export function timesPutOff(events: HistoryEvent[]): number {
  const days = new Set<string>();
  for (const e of events) {
    if (e.type === 'kept' || e.type === 'reopened') days.clear();
    if (e.note === UNDONE) {
      days.delete(ymd(new Date(e.t)));
      continue;
    }
    const due = e.type === 'edited' ? (e.fields?.due_date as [string | null, string | null] | undefined) : undefined;
    const later = !!due?.[0] && (due[1] === null ? !e.fields?.due_week : due[1] > due[0]);
    const missed = e.type === 'edited' && !!e.note?.startsWith('Didn’t happen');
    const snoozed = e.type === 'snoozed' && !!e.to && daysBetween(new Date(e.t), new Date(e.to)) >= 1;
    if (later || missed || snoozed) days.add(ymd(new Date(e.t)));
  }
  return days.size;
}

/** Tasks to have a word about, most put off first. Not while they're planned for a later day. */
export function putOff(tasks: Task[], logs: Logs, atLeast: number, now = new Date()): { task: Task; times: number }[] {
  if (atLeast < 1) return [];
  return tasks
    .filter((t) => isOpen(t) && !t.recurrence && t.project !== INCUBATOR && !isSnoozed(t, now) && !isDeferred(t, now) && !t.due_week && (!t.due_date || t.due_date <= ymd(now)) && !t.tags.includes('waiting') && !t.tags.includes('event'))
    .map((task) => ({ task, times: timesPutOff(logs.get(task.id) ?? []) }))
    .filter((x) => x.times >= atLeast)
    .sort((a, b) => b.times - a.times);
}
