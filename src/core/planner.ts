// Today planner (§5.1), smart lists (A19), energy routing (A13), calendar whitespace and contexts (A12.1),
// "The One Thing" (A12.3), decay (A15), Zen mode (A17) and Incubator resurrection (A18).
import { lengthOf } from './timers';
import { inContext } from './contexts';
import { addDays, at, currentWeek, daysBetween, parseYmd, ymd } from './dates';
import { clockOf, isLooseToday, isPastDue, partAt } from './dayparts';
import { createdAt } from './files';
import { compareRank } from './rank';
import { isDeepWork, isQuickWin, compareTasks } from './views';
import { IMPORTANT_TAG, type Task } from './types';

// ---------- Today ----------

export interface CalendarBusy {
  start: Date;
  end: Date;
  title?: string;
  /** Provider event id, to skip events that are Hacer tasks themselves. */
  id?: string;
}

export interface PlanInput {
  tasks: Task[];
  locked: Set<string>;
  limit: number;
  now?: Date;
  /** Events from your real calendar today (read-only). */
  busy?: CalendarBusy[];
  /** Paths you skipped today ("not today"). */
  skipped?: Set<string>;
  /** Paths already sequential "next steps". */
  nextSteps?: Set<string>;
}

export interface TodayPlan {
  /** Timed tasks and events today. Don't count against the limit. */
  fixed: Task[];
  /** Today, in a part of the day ("before bed"), in the order they come round. Don't count against the limit either. */
  loose: Task[];
  /** Due today or earlier. */
  due: Task[];
  /** Suggested by the planner (dashed outline until kept). */
  suggested: Task[];
  freeMinutes: number;
}

export const isTimed = (t: Task) => !!t.due_time;
export const isOpen = (t: Task) => t.status !== 'done';
/** True when the task has a future start_date (deferred until that day). */
export const isDeferred = (t: Pick<Task, 'status' | 'start_date'>, now = new Date()): boolean => t.status !== 'done' && !!t.start_date && t.start_date > ymd(now);

/** Open tasks deferred to a future start_date, ordered soonest first. */
export function deferredTasks(tasks: Task[], now = new Date()): Task[] {
  return tasks
    .filter((t) => isDeferred(t, now))
    .sort((a, b) => (a.start_date! !== b.start_date! ? (a.start_date! < b.start_date! ? -1 : 1) : compareTasks(a, b)));
}

/** Minutes of today between now-ish and 8 working hours, minus events. */
export function freeMinutesToday(busy: CalendarBusy[] = [], fixed: Task[] = []): number {
  const booked = busy.reduce((s, b) => s + Math.max(0, (b.end.getTime() - b.start.getTime()) / 60_000), 0) + fixed.reduce((s, t) => s + lengthOf(t), 0);
  return Math.max(0, 480 - booked);
}

export function plannerScore(t: Task, opts: { now: Date; freeMinutes: number; nextSteps?: Set<string> }): number {
  const made = createdAt(t.id);
  const waiting = made ? Math.min(7, Math.max(0, daysBetween(made, opts.now))) : 0;
  let s = t.urgency_score * 3 + waiting;
  if (isQuickWin(t)) s += 2;
  if (opts.nextSteps?.has(t.path)) s += 2;
  if (isDeepWork(t) && opts.freeMinutes < 90) s -= 3;
  return s;
}

export function planToday(p: PlanInput): TodayPlan {
  const now = p.now ?? new Date();
  const today = ymd(now);
  const open = p.tasks.filter((t) => isOpen(t) && !p.locked.has(t.path) && !isDeferred(t, now));
  const fixed = open.filter((t) => t.due_date === today && isTimed(t)).sort((a, b) => (a.due_time! < b.due_time! ? -1 : 1));
  const loose = open.filter((t) => isLooseToday(t, now)).sort((a, b) => clockOf(a)!.localeCompare(clockOf(b)!) || compareTasks(a, b));
  const due = open.filter((t) => t.due_date && t.due_date <= today && !fixed.includes(t) && !loose.includes(t)).sort(compareTasks);
  const freeMinutes = freeMinutesToday(p.busy, fixed);
  const room = Math.max(0, p.limit - due.length);
  // Flexible weekly tasks (due_week) live in their own "This week" list so they aren't duplicated in suggestions.
  const pool = open.filter((t) => !t.due_date && !t.due_week && !p.skipped?.has(t.path));
  const suggested = pool
    .map((t) => [t, plannerScore(t, { now, freeMinutes, nextSteps: p.nextSteps })] as const)
    .sort((a, b) => b[1] - a[1] || compareTasks(a[0], b[0]))
    .slice(0, room)
    .map(([t]) => t);
  return { fixed, loose, due, suggested, freeMinutes };
}

/** Open flexible tasks scheduled for this week or carried over from an earlier week (no specific date). */
export function thisWeekTasks(tasks: Task[], now = new Date(), locked?: Set<string>): Task[] {
  const cur = currentWeek(now);
  return tasks
    .filter((t) => isOpen(t) && !t.due_date && !!t.due_week && t.due_week <= cur && !isDeferred(t, now) && !locked?.has(t.path))
    .sort((a, b) => (a.due_week! !== b.due_week! ? (a.due_week! < b.due_week! ? -1 : 1) : compareTasks(a, b)));
}

// ---------- A19: Planned and Important ----------

export type PlannedGroup = 'Overdue' | 'Today' | 'Tomorrow' | 'This week' | 'Later';

export function plannedGroups(tasks: Task[], now = new Date()): { group: PlannedGroup; tasks: Task[] }[] {
  const today = ymd(now);
  const tomorrow = ymd(addDays(now, 1));
  const weekEnd = ymd(addDays(now, 7 - ((now.getDay() + 6) % 7))); // through Sunday
  const curWeek = currentWeek(now);
  const groups: Record<PlannedGroup, Task[]> = { Overdue: [], Today: [], Tomorrow: [], 'This week': [], Later: [] };
  for (const t of tasks) {
    if (!isOpen(t)) continue;
    if (t.due_date) {
      const d = t.due_date;
      const g: PlannedGroup = isPastDue(t, now) ? 'Overdue' : d <= today ? 'Today' : d === tomorrow ? 'Tomorrow' : d < weekEnd ? 'This week' : 'Later';
      groups[g].push(t);
    } else if (t.due_week) {
      const g: PlannedGroup = t.due_week < curWeek ? 'Overdue' : t.due_week === curWeek ? 'This week' : 'Later';
      groups[g].push(t);
    } else if (t.start_date && t.start_date > today) {
      groups.Later.push(t);
    }
  }
  const keyOf = (t: Task) => t.due_date ?? t.start_date ?? `~${t.due_week ?? '9999'}`;
  const order = (a: Task, b: Task) => {
    const ka = keyOf(a);
    const kb = keyOf(b);
    if (ka !== kb) return ka < kb ? -1 : 1;
    const [ca, cb] = [clockOf(a), clockOf(b)];
    if (ca && cb && ca !== cb) return ca < cb ? -1 : 1;
    if (ca && !cb) return -1;
    if (cb && !ca) return 1;
    return compareRank(a, b);
  };
  return (Object.keys(groups) as PlannedGroup[]).filter((g) => groups[g].length).map((g) => ({ group: g, tasks: groups[g].sort(order) }));
}

export const isStarred = (t: Pick<Task, 'tags'>) => t.tags.includes(IMPORTANT_TAG);

export function importantTasks(tasks: Task[], includeUrgent = false): Task[] {
  return tasks
    .filter((t) => isOpen(t) && (isStarred(t) || (includeUrgent && t.urgency_score >= 4)))
    .sort((a, b) => (a.due_date && b.due_date ? (a.due_date < b.due_date ? -1 : a.due_date > b.due_date ? 1 : compareRank(a, b)) : a.due_date ? -1 : b.due_date ? 1 : compareRank(a, b)));
}

// ---------- A13: energy routing ----------

export interface EnergyHours {
  peak: [string, string]; // "09:00", "12:00"
  slump: [string, string];
}
export const DEFAULT_ENERGY_HOURS: EnergyHours = { peak: ['09:00', '12:00'], slump: ['13:00', '16:00'] }; // D23: slump from 13:00

const inWindow = (now: Date, [a, b]: [string, string]) => {
  const t = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  return t >= a && t < b;
};

export type EnergyPhase = 'peak' | 'slump' | 'normal';
export function energyPhase(now: Date, h: EnergyHours = DEFAULT_ENERGY_HOURS): EnergyPhase {
  return inWindow(now, h.peak) ? 'peak' : inWindow(now, h.slump) ? 'slump' : 'normal';
}

const energyRank = { low: 0, medium: 1, high: 2 } as const;
const energyOf = (t: Task) => t.energy_level ?? 'medium';

/** Sort for the time of day. In the slump, high-energy tasks go to `saved` (unless urgent or due today). */
export function routeByEnergy(tasks: Task[], now = new Date(), h: EnergyHours = DEFAULT_ENERGY_HOURS): { shown: Task[]; saved: Task[] } {
  const phase = energyPhase(now, h);
  const today = ymd(now);
  const pressing = (t: Task) => t.urgency_score >= 5 || (!!t.due_date && t.due_date <= today);
  if (phase === 'peak') return { shown: [...tasks].sort((a, b) => energyRank[energyOf(b)] - energyRank[energyOf(a)] || compareTasks(a, b)), saved: [] };
  if (phase === 'slump') {
    const saved = tasks.filter((t) => energyOf(t) === 'high' && !pressing(t));
    const shown = tasks.filter((t) => !saved.includes(t)).sort((a, b) => {
      const qa = energyOf(a) === 'low' || isQuickWin(a) ? 0 : 1;
      const qb = energyOf(b) === 'low' || isQuickWin(b) ? 0 : 1;
      return qa - qb || compareTasks(a, b);
    });
    return { shown, saved };
  }
  return { shown: [...tasks].sort(compareTasks), saved: [] };
}

// ---------- A12.1: contexts and calendar whitespace ----------

export interface Context {
  /** place (default): also shows tasks with no place. list: only its own tasks, hides nothing else. */
  kind?: 'place' | 'list';
  name: string;
  mutedProjects: string[];
  mutedTags: string[];
}

/** Hidden while this context is on: not in its @list (see inContext), or muted by its rules. */
export function isMuted(t: Task, ctx: Context | null): boolean {
  if (!ctx) return false;
  if (!inContext(t, ctx.name)) return true;
  const p = t.project.toLowerCase();
  return ctx.mutedProjects.some((m) => p === m.toLowerCase() || p.startsWith(m.toLowerCase() + '/')) || t.tags.some((tag) => ctx.mutedTags.map((x) => x.toLowerCase().replace(/^#/, '')).includes(tag));
}

/** Minutes until the next event (all-day ignored); null when nothing else today. */
export function freeWindow(busy: CalendarBusy[], now = new Date()): { minutes: number; next: CalendarBusy } | null {
  const upcoming = busy.filter((b) => b.end > now).sort((a, b) => a.start.getTime() - b.start.getTime());
  const next = upcoming.find((b) => b.start > now);
  const inside = upcoming.find((b) => b.start <= now && b.end > now);
  if (inside) return { minutes: 0, next: inside };
  if (!next || ymd(next.start) !== ymd(now)) return null;
  return { minutes: Math.floor((next.start.getTime() - now.getTime()) / 60_000), next };
}

export function fitsWindow(t: Task, minutes: number | null): boolean {
  if (minutes === null || minutes > 60) return true;
  if (minutes <= 15) return t.estimated_minutes <= 5;
  return lengthOf(t) <= minutes;
}

// ---------- A12.3: The One Thing ----------

export interface OneThingInput extends PlanInput {
  context?: Context | null;
  energyHours?: EnergyHours;
  skippedOne?: Set<string>;
}

export function nextOneThing(p: OneThingInput): Task | null {
  const now = p.now ?? new Date();
  const plan = planToday(p);
  const fixedNow = plan.fixed.find((t) => {
    const start = at(t.due_date!, t.due_time);
    return start.getTime() - now.getTime() <= 15 * 60_000 && start.getTime() + lengthOf(t) * 60_000 > now.getTime();
  });
  if (fixedNow && !p.skippedOne?.has(fixedNow.path)) return fixedNow;
  const win = freeWindow(p.busy ?? [], now);
  // "Before bed" comes up once it's nearly that time (or past it).
  const ripe = plan.loose.find((t) => partAt(t.due_date!, t.due_part!).getTime() - now.getTime() <= 60 * 60_000 && !isMuted(t, p.context ?? null) && !p.skippedOne?.has(t.path) && fitsWindow(t, win?.minutes ?? null));
  if (ripe) return ripe;
  const candidates = [...plan.due, ...plan.suggested].filter((t) => !isMuted(t, p.context ?? null) && !p.skippedOne?.has(t.path) && fitsWindow(t, win?.minutes ?? null));
  const { shown } = routeByEnergy(candidates, now, p.energyHours);
  return shown[0] ?? plan.loose.find((t) => !isMuted(t, p.context ?? null) && !p.skippedOne?.has(t.path)) ?? null;
}

// ---------- A15: decay ----------

export type DecayStage = 0 | 7 | 14 | 21;

export function decayStage(t: Task, lastTouched: Date | null, now = new Date(), opts: { locked?: boolean; snoozed?: boolean } = {}): DecayStage {
  if (!isOpen(t) || t.recurrence || opts.locked || opts.snoozed || isDeferred(t, now)) return 0;
  if (t.due_date && t.due_date > ymd(now)) return 0;
  if (!t.due_date && t.due_week && t.due_week >= currentWeek(now)) return 0;
  const since = lastTouched ?? createdAt(t.id);
  if (!since) return 0;
  const d = daysBetween(since, now);
  return d >= 21 ? 21 : d >= 14 ? 14 : d >= 7 ? 7 : 0;
}

// ---------- A17: Zen mode ----------

/** Overdue + waiting-to-be-sorted. Turns on above `threshold`, off only below threshold − 5. */
export function zenShouldBeOn(pressure: number, wasOn: boolean, threshold = 30): boolean {
  return wasOn ? pressure >= threshold - 5 : pressure > threshold;
}

export function overdueCount(tasks: Task[], now = new Date()): number {
  const curWeek = currentWeek(now);
  return tasks.filter((t) => isOpen(t) && !isDeferred(t, now) && (isPastDue(t, now) || (!t.due_date && !!t.due_week && t.due_week < curWeek))).length;
}

// ---------- A18: Incubator resurrection ----------

/** Three items, weighted towards those not shown for longest. `shown` maps path → last shown (ms). */
export function pickResurrection(items: Task[], shown: Record<string, number>, n = 3, rand: () => number = Math.random): Task[] {
  const pool = items.map((t) => ({ t, w: 1 + Math.min(52, (Date.now() - (shown[t.path] ?? 0)) / (7 * 86_400_000)) }));
  const out: Task[] = [];
  while (out.length < n && pool.length) {
    const total = pool.reduce((s, x) => s + x.w, 0);
    let r = rand() * total;
    const i = Math.max(0, pool.findIndex((x) => (r -= x.w) <= 0));
    out.push(pool[i].t);
    pool.splice(i, 1);
  }
  return out;
}

// ---------- evening roll-over (§5.1) ----------

/** "Before bed" and "by end of day" still have time when the card appears, so they aren't asked about. */
export function rolloverCandidates(tasks: Task[], now = new Date()): Task[] {
  const today = ymd(now);
  return tasks.filter((t) => isOpen(t) && t.due_date === today && !t.recurrence && !(t.due_part === 'before_bed' || t.due_part === 'end_of_day'));
}

export const tomorrowStr = (now = new Date()) => ymd(addDays(now, 1));
export const isPast = (dateYmd: string, now = new Date()) => parseYmd(dateYmd) < new Date(now.getFullYear(), now.getMonth(), now.getDate());
