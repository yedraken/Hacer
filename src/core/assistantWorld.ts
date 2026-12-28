// What the assistant is told besides the task list: habits, goals, templates, timers, the day's plan and, if you
// allow it, how you work and your calendar. Worked out by the same code as the screens, so its numbers match.
import { ACCESS, describeHabit, type AssistantAccess, type World } from './capabilities';
import { addDays, at, parseYmd, ymd } from './dates';
import { goalPace, goalProgress, goalSummary, goalTotal, loggedThisWeek, type Goal } from './goals';
import { completionTime, timeSpent, type HistoryEvent } from './history';
import { dayState, habitAdvice, isPaused, onBreak, pausedUntil, stageOf, streak, strength, weekCount, type DayLog, type Habit } from './habits';
import type { ProjectMeta } from './gtd';
import type { Layout } from './layout';
import { spell, type RestOfDay } from './pace';
import type { CalendarBusy } from './planner';
import type { TaskTemplate } from './templates';
import { countdown, leftOf, lengthOf, type Timer } from './timers';
import type { Task } from './types';

export interface WorldInput {
  access: AssistantAccess;
  now?: Date;
  habits: Habit[];
  logs: Map<string, DayLog>;
  forgiving?: boolean;
  goals: Record<string, Goal>;
  metas: Record<string, ProjectMeta>;
  projects: string[];
  templates: TaskTemplate[];
  timers: Timer[];
  /** Worked out only from what the assistant may see. */
  plan?: RestOfDay | null;
  tasks: Task[];
  history: Map<string, HistoryEvent[]>;
  typical?: number | null;
  busy?: CalendarBusy[];
  layout?: Layout;
}

/** How the last two weeks went: days done of the days it was meant for. */
export function lastTwoWeeks(h: Habit, logs: Map<string, DayLog>, now = new Date()): { done: number; of: number } {
  let done = 0;
  let of = 0;
  for (let i = 0; i < 14; i++) {
    const date = ymd(addDays(now, -i));
    if (h.started && date < h.started) break;
    const s = dayState(h, date, logs.get(date)?.habits[h.id]);
    if (s === 'done' || s === 'small') done++;
    // Today isn't over yet, so not done isn't missed.
    if (s === 'done' || s === 'small' || (s === 'missed' && i > 0)) of++;
  }
  return { done, of };
}

function todayOf(h: Habit, logs: Map<string, DayLog>, now: Date): string {
  const v = logs.get(ymd(now))?.habits[h.id];
  if (onBreak(h, ymd(now))) return 'paused';
  if (typeof v === 'number' && h.kind === 'count') return `${v} of ${h.target}`;
  const s = dayState(h, ymd(now), v);
  return s === 'done' ? 'done' : s === 'small' ? 'small version done' : s === 'rest' ? 'rest day' : s === 'missed' || h.perWeek ? 'not yet' : 'not a day for it';
}

const streakWords = (h: Habit, logs: Map<string, DayLog>, now: Date, forgiving: boolean) => {
  const s = streak(h, logs, now, forgiving);
  return `${s.current} ${s.unit}${s.current === 1 ? '' : 's'}`;
};

export function habitFacts(h: Habit, logs: Map<string, DayLog>, now = new Date(), forgiving = false): Record<string, unknown> {
  const two = lastTwoWeeks(h, logs, now);
  const advice = habitAdvice(h, logs, now);
  return {
    id: h.id,
    name: h.name,
    goal: describeHabit(h),
    today: todayOf(h, logs, now),
    ...(h.perWeek ? { this_week: `${weekCount(h, logs, now)} of ${h.perWeek}` } : { last_14_days: `${two.done} of ${two.of}` }),
    streak: streakWords(h, logs, now, forgiving),
    settled: stageOf(strength(h, logs, now)),
    ...(isPaused(h, now) ? { paused_until: pausedUntil(h, now) ?? 'resumed' } : {}),
    ...(h.remind ? { remind: h.remind } : {}),
    ...(h.cue ? { cue: h.cue } : {}),
    ...(h.small ? { small: h.small } : {}),
    ...(advice ? { app_suggests: advice.text } : {}),
  };
}

export function goalFacts(name: string, g: Goal, by: string | null | undefined, habitName: (id: string) => string | undefined, now = new Date()): Record<string, unknown> {
  const p = goalProgress(g);
  const last = g.log.at(-1);
  return {
    goal: name,
    progress: goalSummary(g, now),
    ...(p !== null ? { percent: Math.round(p * 100) } : {}),
    ...(g.target ? { total: goalTotal(g), target: g.target, unit: g.unit, pace: goalPace(g, by, now) } : {}),
    ...(by ? { by } : {}),
    ...(g.why ? { why: g.why } : {}),
    ...(g.habit ? { habit: habitName(g.habit) ?? g.habit } : {}),
    ...(g.milestones.length ? { reached: g.milestones.filter((m) => m.done).map((m) => m.text), milestones_to_go: g.milestones.filter((m) => !m.done).map((m) => m.text) } : {}),
    ...(last ? { last_logged: last.at.slice(0, 10) } : {}),
    logged_this_week: loggedThisWeek(g, now),
  };
}

/** Finished in the last week, and how much on a normal day. Titles and minutes, nothing else. */
export function workFacts(tasks: Task[], history: Map<string, HistoryEvent[]>, typical: number | null | undefined, now = new Date()): Record<string, unknown> {
  const from = ymd(addDays(now, -6));
  const done = tasks
    .filter((t) => t.status === 'done')
    .map((t) => ({ t, at: completionTime(t, history.get(t.id)) }))
    .filter((x): x is { t: Task; at: Date } => !!x.at && ymd(x.at) >= from)
    .sort((a, b) => b.at.getTime() - a.at.getTime());
  const days: Record<string, { tasks: number; minutes: number }> = {};
  for (const { t, at: when } of done) {
    const d = (days[ymd(when)] ??= { tasks: 0, minutes: 0 });
    d.tasks++;
    d.minutes += timeSpent(history.get(t.id) ?? []) ?? lengthOf(t);
  }
  return { ...(typical ? { normal_day: spell(typical) } : {}), finished_last_7_days: days, latest: done.slice(0, 25).map(({ t, at: when }) => `${t.title} (${ymd(when)})`) };
}

const hm = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;

export function planFacts(p: RestOfDay): Record<string, unknown> {
  return { free_minutes: p.left, until: hm(p.until), planned_minutes: p.planned, ...(p.planned > p.left ? { over_by_minutes: p.planned - p.left } : {}), keep: p.keep.map((t) => t.id), can_wait: p.wait.map((w) => ({ id: w.task.id, to: w.to ?? 'repeats, so it stays' })) };
}

/** Lines for the prompt, and the names a reply may point at. */
export function buildWorld(w: WorldInput): { lines: string[]; world: World } {
  const now = w.now ?? new Date();
  const { access } = w;
  const lines: string[] = [];
  const add = (label: string, v: unknown) => lines.push(`${label}: ${JSON.stringify(v)}.`);
  const names = (all: string[]) => all.map((n) => ({ id: n, name: n }));
  if (access.habits) add('Habits (as the app works them out)', w.habits.slice(0, 40).map((h) => habitFacts(h, w.logs, now, w.forgiving)));
  if (access.goals) {
    const habitName = (id: string) => (access.habits ? w.habits.find((h) => h.id === id)?.name : undefined);
    add('Goals', Object.entries(w.goals).slice(0, 30).map(([name, g]) => goalFacts(name, access.habits ? g : { ...g, habit: null }, w.metas[name]?.goal_date, habitName, now)));
  }
  add('Saved templates', w.templates.slice(0, 40).map((t) => ({ name: t.name, items: t.items.slice(0, 12), ...(t.items.length > 12 ? { more: t.items.length - 12 } : {}) })));
  add('Timers', w.timers.filter((t) => t.phase !== 'waiting').map((t) => ({ target_id: t.id, title: t.title, state: t.phase === 'over' ? 'time is up' : t.phase, left: countdown(leftOf(t, now.getTime())) })));
  if (w.plan) add(`The app's plan for the rest of today${access.calendar ? '' : ' (calendar events not counted, because you can’t see the calendar)'}`, planFacts(w.plan));
  if (access.history) add('How the user works', workFacts(w.tasks, w.history, w.typical, now));
  if (access.calendar) add('Calendar, next 7 days (busy)', (w.busy ?? []).filter((b) => b.end > now && b.start < at(ymd(addDays(now, 8)), '00:00')).slice(0, 60).map((b) => ({ day: `${ymd(b.start)} ${parseYmd(ymd(b.start)).toLocaleDateString('en-GB', { weekday: 'short' })}`, from: hm(b.start), to: hm(b.end), ...(b.title ? { title: b.title } : {}) })));
  if (w.layout) {
    const l = w.layout;
    add('Layout on this device', { opens_on: l.start, screens: l.screens, today_order: l.todayOrder, hidden: [...l.hiddenScreens.map((x) => `screen:${x}`), ...l.hiddenToday.map((x) => `today:${x}`), ...l.hiddenTools.map((x) => `button:${x}`), ...l.hiddenFields.map((x) => `field:${x}`), ...l.hiddenRow.map((x) => `row:${x}`)] });
  }
  return {
    lines,
    world: {
      access,
      projects: [...w.projects],
      templates: names(w.templates.map((t) => t.name)),
      ...(access.habits ? { habits: w.habits.map((h) => ({ id: h.id, name: h.name })) } : {}),
      ...(access.goals ? { goals: names(Object.keys(w.goals)) } : {}),
    },
  };
}

// ---------- answers shown by the app itself (never the model's arithmetic) ----------

export function habitReport(habits: Habit[], logs: Map<string, DayLog>, now = new Date(), forgiving = false): string {
  if (!habits.length) return 'You have no habits yet.';
  return habits
    .map((h) => {
      const two = lastTwoWeeks(h, logs, now);
      const s = streak(h, logs, now, forgiving).current;
      const how = h.perWeek ? `${weekCount(h, logs, now)} of ${h.perWeek} this week` : two.of ? `${two.done} of the last ${two.of} days` : 'just started';
      return `${h.name}: ${[`today ${todayOf(h, logs, now)}`, how, s ? `${streakWords(h, logs, now, forgiving)} in a row` : ''].filter(Boolean).join(' · ')}`;
    })
    .join('\n');
}

export function goalReport(goals: [string, Goal][], metas: Record<string, ProjectMeta>, now = new Date()): string {
  if (!goals.length) return 'You have no goals yet.';
  return goals
    .map(([name, g]) => {
      const p = goalProgress(g);
      const next = g.milestones.find((m) => !m.done)?.text;
      const by = metas[name]?.goal_date;
      return `${name}: ${[goalSummary(g, now) + (p !== null ? ` (${Math.round(p * 100)}%)` : ''), g.target ? goalPace(g, by, now) : by ? `by ${by}` : '', next ? `next: ${next}` : ''].filter(Boolean).join(' · ')}`;
    })
    .join('\n');
}

export function timerReport(timers: Timer[], now = Date.now()): string {
  const on = timers.filter((t) => t.phase !== 'waiting');
  if (!on.length) return 'No timer is on.';
  return on.map((t) => `${t.title}: ${t.phase === 'over' ? 'time’s up' : `${countdown(leftOf(t, now))} left${t.phase === 'paused' ? ' (paused)' : ''}`}`).join('\n');
}

const dayWord = (d: string, now: Date) => (d === ymd(addDays(now, 1)) ? 'tomorrow' : parseYmd(d).toLocaleDateString('en-GB', { weekday: 'long' }));

export function planReport(p: RestOfDay, now = new Date()): string {
  if (!p.keep.length && !p.wait.length) return `Nothing left for today. About ${spell(p.left)} free before ${hm(p.until)}.`;
  const row = (t: Task, more = '') => `• ${t.title} (${spell(p.minutesOf(t))}${more})`;
  const over = p.planned - p.left;
  return [
    `${spell(p.planned)} of tasks, ${p.usual ? `${spell(p.left)} left of a normal day for you` : `${spell(p.left)} free before ${hm(p.until)}`}${over >= 5 ? `: ${spell(over)} too much` : ''}.`,
    p.keep.length ? `Keep today:\n${p.keep.map((t) => row(t)).join('\n')}` : '',
    p.wait.length ? `Can wait:\n${p.wait.map((w) => row(w.task, w.to ? `, ${dayWord(w.to, now)}` : ', repeats so it stays')).join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** "your habits and goals", for the note in the assistant panel. */
export function accessWords(a: AssistantAccess): { sees: string; hidden: string } {
  const say = (on: boolean) => (Object.keys(ACCESS) as (keyof AssistantAccess)[]).filter((k) => a[k] === on).map((k) => ACCESS[k].label.toLowerCase()).join(', ');
  return { sees: say(true), hidden: say(false) };
}
