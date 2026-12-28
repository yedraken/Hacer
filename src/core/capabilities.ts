// The one list of what the AI can see and do in Hacer.
//
// Every feature says here what the model may read (and which switch in Settings allows it), and every action
// says how the model asks for it, how the request is checked, how it's shown, whether it needs a tap and
// whether it can be undone. The instructions sent to the model, the checks on its reply and the settings
// screen are all made from this list, and app/assistantActions.ts has to have code for each action or the
// app doesn't compile. So: adding a feature? Add it here, and the assistant and voice notes know about it.
import { contextKey } from './contexts';
import { AI_PROVIDERS, SETTINGS_SECTIONS, checkSettings, describeSettings, type SettingPlatform } from './assistantSettings';
import { DATE, TIME, cleanName, describeOptions, describeWhen, steps, str, tagList, taskFields, type TaskFields } from './assistantFields';
import { asDayPart, DAY_PARTS, PART_LABEL, partTime } from './dayparts';
import { DAY_SHORT, howOften, type Habit } from './habits';
import { parseAmount, withUnit } from './goals';
import { cleanLayout, ROW_BITS, SCREENS, TASK_FIELDS, TODAY_LISTS, TODAY_PARTS, TOOLS, WORKFLOWS, type Layout } from './layout';
import { dayLabel } from './nlp';
import { CATEGORIES } from './types';

// ---------- what you let it see ----------

export const ACCESS = {
  habits: { label: 'Habits', hint: 'Names, goals, streaks and how the last weeks went. Needed to log or change them.' },
  goals: { label: 'Goals', hint: 'Targets, milestones, dates and progress, not your log notes.' },
  history: { label: 'How you work', hint: 'What you finished lately, how long things really take you and what you keep putting off.' },
  calendar: { label: 'Calendar', hint: 'Times and names of events in the next week, to plan around them.' },
} as const;
export type AccessKey = keyof typeof ACCESS;
export type AssistantAccess = Record<AccessKey, boolean>;
/** The features you ask it about are on; records of how you spend your time are up to you. */
export const DEFAULT_ACCESS: AssistantAccess = { habits: true, goals: true, history: false, calendar: false };
const noAccess = (k: AccessKey) => `The assistant can’t see your ${ACCESS[k].label.toLowerCase()}. You can allow it in Settings › Assistant.`;

export type Feature = 'tasks' | 'projects' | 'lists' | 'habits' | 'goals' | 'templates' | 'timers' | 'planning' | 'layout' | 'app';

export interface PromptOptions {
  /** Settings → reminders: minutes before a timed task's time (null = off). */
  defaultReminder?: number | null;
  /** Which app this is: settings marked for another platform are left out. */
  platform?: SettingPlatform | 'web';
  /** The current settings (AppSettings); with it the model can read and change them. */
  settings?: unknown;
  /** Providers with a key on this device (never the keys). */
  aiKeys?: string[];
  /** Names of places saved on tasks, for remind_at_place. */
  places?: string[];
  contexts?: string[];
  categories?: string[];
  sync?: { provider: string; connected: boolean };
  access?: AssistantAccess;
  /** What it may see besides tasks, one line per feature (see assistantWorld.ts). */
  world?: string[];
}

function defaultReminderText(o: PromptOptions): string {
  if (o.defaultReminder === undefined) return "the user's default reminder";
  if (o.defaultReminder === null) return 'no reminder (the user turned default reminders off)';
  return `the user's default: tasks with a due_time remind ${o.defaultReminder ? `${o.defaultReminder} min before` : 'at their time'}, tasks without one don't remind`;
}

interface FeatureSpec {
  title: string;
  access?: AccessKey;
  /** Only in the chat, with settings (not when sorting a voice note). */
  chatOnly?: boolean;
  /** How it works, for the model. */
  notes?: (o: PromptOptions) => string;
}

export const FEATURES: Record<Feature, FeatureSpec> = {
  tasks: {
    title: 'Tasks',
    notes: (o) => `Flexible weekly tasks & defer dates: use "due_week": "this_week" | "next_week" | "YYYY-Www" (and omit due_date) for tasks that must happen sometime during a week without a specific day (e.g. weekly shop). Combine due_week with "repeat": "weekly", "every:2w", or "after:2w". Use "start_date": "YYYY-MM-DD" to defer a task until it can be started (hidden from Today/Inbox until then).
Calendar and places: in_calendar true adds the task to the user's calendar (it needs a due_date), false takes it out. remind_at_place "here" reminds when the user comes back to where this device is now; or use a saved place: ${JSON.stringify(o.places ?? [])}; null stops it. Place reminders ring on the Android phone.
Repeats and reminders (the app does both; never say it can't):
- Anything that happens again (every week, every Monday, daily, monthly…) is ONE task with "repeat". Never make one task per day, week or occurrence: when the user ticks it off, the app adds the next one.
- repeat is one of: "daily", "weekdays", "weekly" (same weekday as due_date, or flexible next week when using due_week), "weekly:mon,thu", "every:3d", "every:2w", "every:3mo", "after:14d" / "after:2w" / "after:1mo" (repeats N days/weeks/months AFTER completion), "monthly" (same day of the month as due_date), "monthly:15", "monthly:1mon" (first Monday; "-1fri" = last Friday), "monthly:1wd" (first weekday of the month), "yearly", "yearly:03-14". null stops it repeating.
- due_date is the first time it happens; add due_time when the user gives a time.
Vague times of day: when the user gives a loose time instead of a clock time, set due_part and leave due_time out; never invent an exact time. "before I sleep / go to bed" = before_bed; "by the end of the day", "before the day is over" = end_of_day; "EOD", "close of business" = end_of_work; "tonight" = tonight; "after lunch" = afternoon; "when I get home" = evening. With no other day given, due_date is today (between midnight and 04:00, before_bed belongs to yesterday's date). "At some point today" is just due_date today. due_part tasks remind around that part of the day (${DAY_PARTS.map((p) => `${p} ${partTime(p)}`).join(', ')}).
- timer: true = when its due_time comes the task starts a countdown by itself (as long as estimated_minutes, any whole number of minutes) and goes off when time is up. It needs a due_date and due_time. Several can run at once. Only set it when the user asks for a timer or countdown.
- reminder: "0" = at the task's time, "-15m" or "-2h" = that long before it, "YYYY-MM-DDTHH:MM" = at that moment, "off" = never, null = ${defaultReminderText(o)}. A repeating task reminds again each time.
- must_not_miss: true rings a full-screen alarm instead of a notification.
- snooze_until hides a task until then; status "doing" marks it in progress; custom_status is a short label like "Left voicemail"; waits_for lists task ids that must be done first.`,
  },
  projects: { title: 'Projects' },
  lists: { title: 'Categories and @lists', chatOnly: true, notes: () => `Categories and @lists (you CAN create and remove both; never say you can't): users often call @lists "categories".` },
  habits: {
    title: 'Habits',
    access: 'habits',
    notes: () => `Habits are things to do regularly and keep track of (gym three times a week, eight glasses of water a day, read every evening). They have streaks and their own screen, so use CREATE_HABIT for them, not a repeating task. A chore or appointment that repeats (bins, rent, a class at a set time) is a repeating task. To make a habit easier: give it a "small" version, a cue, or fewer times a week.`,
  },
  goals: {
    title: 'Goals',
    access: 'goals',
    notes: () => `A goal is something that takes weeks or months; it is a project with a target, milestones and a log, so its next steps are tasks with "project" set to the goal's name. Work out percentages, what's left and whether the user is on track only from the numbers given here. When the user says what they did ("I've saved another £200", "finished a book"), use LOG_GOAL.`,
  },
  templates: { title: 'Templates', notes: () => `Templates are checklists the user saved to use again. If one fits what they ask for ("use my packing checklist"), use it instead of writing your own steps.` },
  timers: { title: 'Timers', notes: () => `Timers: these actions control a countdown now. To have one start later by itself, set "timer": true on a task with a time.` },
  planning: {
    title: 'Planning the day',
    notes: () => `Planning: the app has its own planning engine (free time before bed, calendar, deadlines, how long things take this user). For "what fits today", "reorganise my evening" or "I'm exhausted", use PLAN_REST_OF_DAY rather than moving tasks one by one, and agree with the numbers it gives here.`,
  },
  layout: { title: 'Layout', chatOnly: true, notes: () => `Layout: only what shows on this device; hiding something never deletes or switches it off. Ready-made layouts: ${WORKFLOWS.map((w) => `${w.id} (${w.title}: ${w.who})`).join('; ')}. "Simpler" = simple; "ADHD-friendly", "overwhelmed" = calm.` },
  app: { title: 'App settings', chatOnly: true },
};

// ---------- actions ----------

export interface HabitFields {
  name?: string;
  icon?: string;
  target?: number;
  unit?: string;
  step?: number;
  days?: number[];
  per_week?: number;
  cue?: string;
  small?: string;
  why?: string;
  remind?: string | null;
}
export interface GoalFields {
  why?: string;
  target?: number | null;
  unit?: string;
  by?: string | null;
  /** Id or name of a habit; null unlinks. */
  habit?: string | null;
}
export type LayoutPatch = Partial<Layout>;

/** Habits, goals, templates and projects are named by id or by name, so one made in the same reply can be used. */
export type Mutation =
  | { action: 'CREATE_TASK'; payload: TaskFields & { title: string; subtasks?: string[] } }
  | { action: 'UPDATE_TASK'; target_id: string; payload: TaskFields }
  | { action: 'APPEND_SUBTASKS'; target_id: string; payload: string[] }
  | { action: 'COMPLETE_TASK'; target_id: string }
  /** Moves the task to the bin (Undo puts it back). */
  | { action: 'DELETE_TASK'; target_id: string }
  | { action: 'CREATE_PROJECT'; name: string }
  | { action: 'UPDATE_PROJECT'; project: string; flow?: 'sequential' | 'parallel'; by?: string | null }
  /** Adds or updates a @context / @list chip. */
  | { action: 'CREATE_CONTEXT'; name: string; kind?: 'place' | 'list'; muted_projects?: string[]; muted_tags?: string[] }
  /** Removes a @context / @list chip (and by default strips its @tag from open tasks). */
  | { action: 'REMOVE_CONTEXT'; name: string; remove_from_tasks?: boolean }
  /** Adds a custom task category. */
  | { action: 'CREATE_CATEGORY'; name: string }
  /** Removes a task category (can't remove the last remaining one). */
  | { action: 'REMOVE_CATEGORY'; name: string }
  | { action: 'CREATE_HABIT'; payload: HabitFields & { name: string } }
  | { action: 'UPDATE_HABIT'; habit: string; payload: HabitFields }
  /** `value` sets the day's amount (or true/false, the small version, a rest day); `add` adds to it. */
  | { action: 'LOG_HABIT'; habit: string; value?: number | boolean | 'small' | 'rest'; add?: number; date?: string }
  /** `until` = the day it starts again; absent = until resumed. */
  | { action: 'PAUSE_HABIT'; habit: string; until?: string }
  | { action: 'RESUME_HABIT'; habit: string }
  | { action: 'DELETE_HABIT'; habit: string }
  | { action: 'GET_HABIT_PROGRESS'; habit?: string }
  | { action: 'CREATE_GOAL'; name: string; payload: GoalFields & { milestones?: string[] } }
  | { action: 'UPDATE_GOAL'; goal: string; payload: GoalFields }
  /** `amount` adds to the total; `total` says what it is now. */
  | { action: 'LOG_GOAL'; goal: string; amount?: number; total?: number; note?: string }
  | { action: 'ADD_MILESTONES'; goal: string; milestones: string[] }
  | { action: 'SET_MILESTONE'; goal: string; milestone: string; done: boolean }
  | { action: 'DELETE_GOAL'; goal: string }
  | { action: 'GET_GOAL_PROGRESS'; goal?: string }
  | { action: 'CREATE_TEMPLATE'; name: string; items: string[] }
  | { action: 'UPDATE_TEMPLATE'; template: string; name?: string; items?: string[]; add?: string[]; remove?: string[] }
  | { action: 'DELETE_TEMPLATE'; template: string }
  /** A new task with the template's steps, or its steps added to `target_id`. */
  | { action: 'USE_TEMPLATE'; template: string; target_id?: string; title?: string; due_date?: string }
  | { action: 'SAVE_AS_TEMPLATE'; target_id: string; name?: string }
  | { action: 'START_TIMER'; target_id?: string; title?: string; minutes?: number }
  /** Without a target: the timer that's on, if there's only one. */
  | { action: 'PAUSE_TIMER'; target_id?: string }
  | { action: 'RESUME_TIMER'; target_id?: string }
  | { action: 'ADD_TIMER_TIME'; target_id?: string; minutes: number }
  | { action: 'STOP_TIMER'; target_id?: string }
  | { action: 'GET_TIMERS' }
  | { action: 'GET_DAY_PLAN' }
  | { action: 'PLAN_REST_OF_DAY'; relax_minutes?: number; keep?: string[]; move?: string[] }
  | { action: 'UPDATE_LAYOUT'; hide?: string[]; show?: string[]; screens?: string[]; today_order?: string[]; start?: string }
  | { action: 'USE_LAYOUT'; layout: string }
  /** Checked against SETTING_SPECS: { "reminders.defaultBefore": 15, "theme": "night" }. */
  | { action: 'UPDATE_SETTINGS'; payload: Record<string, unknown> }
  /** The app asks the user for the key on this device; the key never goes to the model. */
  | { action: 'SET_AI_KEY'; provider: string }
  | { action: 'REMOVE_AI_KEY'; provider: string }
  | { action: 'SYNC_NOW' }
  | { action: 'OPEN_SETTINGS'; section: string };

export type ActionName = Mutation['action'];
export type MutationOf<A extends ActionName> = Extract<Mutation, { action: A }>;

export interface Named {
  id: string;
  name: string;
}
/** What there is to point at. A list that's missing can't be seen (no permission, or not loaded). */
export interface World {
  habits?: Named[];
  goals?: Named[];
  templates?: Named[];
  projects?: string[];
  access?: AssistantAccess;
}

type Raw = Record<string, unknown>;
export interface CheckContext extends World {
  known: Set<string>;
  categories: string[];
  now: Date;
}
export interface Names {
  task: (id: string) => string;
  habit?: (ref: string) => string;
}

interface Capability<A extends ActionName> {
  feature: Feature;
  /** change = Undo puts it back; answer = the app works it out and nothing changes; once = happens, can't be taken back. */
  kind: 'change' | 'answer' | 'once';
  /** Waits for a tap even when changes apply straight away. */
  confirm?: true;
  /** For the model: the JSON, and when to use it. */
  says: (o: PromptOptions) => string;
  /** The change if it's usable, or why not (shown to the user). */
  check: (m: Raw, c: CheckContext) => MutationOf<A> | string;
  label: (m: MutationOf<A>, n: Names) => string;
}

const obj = (v: unknown): Raw => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : {});
/** Models put fields beside "action" or inside "payload": either is fine. */
const flat = (m: Raw): Raw => ({ ...m, ...obj(m.payload) });
const q = (s: string) => `“${s}”`;
const list = (xs: string[]) => xs.join(', ');
const NO_TASK = 'It pointed at a task that isn’t there.';
const num = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? (parseAmount(v) ?? NaN) : NaN;
  return Number.isFinite(n) ? n : undefined;
};
const wholeMinutes = (v: unknown, max: number): number | undefined => {
  const n = num(v);
  return n !== undefined && Math.round(n) >= 1 && Math.round(n) <= max ? Math.round(n) : undefined;
};
const day = (v: unknown): string | undefined => (typeof v === 'string' && DATE.test(v.trim()) && !Number.isNaN(new Date(`${v.trim()}T12:00`).getTime()) ? v.trim() : undefined);
const line = (v: unknown, max: number) => str(v, max)?.replace(/\s+/g, ' ');

/** By id, by name, or by the one name that contains it ("running" → "Go running"). */
export function findNamed<T extends Named>(all: T[], v: unknown): T | undefined {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (!s) return undefined;
  const hit = all.find((x) => x.id.toLowerCase() === s) ?? all.find((x) => x.name.toLowerCase() === s);
  if (hit) return hit;
  const near = all.filter((x) => x.name.toLowerCase().includes(s) || (x.name.length > 3 && s.includes(x.name.toLowerCase())));
  return near.length === 1 ? near[0] : undefined;
}
function pick(all: Named[] | undefined, v: unknown, what: string): Named | string {
  const hit = findNamed(all ?? [], v);
  if (hit) return hit;
  const said = str(v, 60);
  return said ? `There’s no ${what} called ${q(said)}.` : `It didn’t say which ${what}.`;
}
const taken = (all: Named[] | undefined, name: string) => (all ?? []).some((x) => x.name.toLowerCase() === name.toLowerCase());
/** Made in this reply, so the rest of the reply can point at it. */
const nowThere = (all: Named[] | undefined, name: string) => void all?.push({ id: name, name });

const DAY_WORDS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
function weekdays(v: unknown): number[] | undefined {
  if (v === 'weekdays') return [1, 2, 3, 4, 5];
  if (v === 'weekends') return [6, 0];
  if (v === 'daily' || v === 'every day') return [1, 2, 3, 4, 5, 6, 0];
  if (!Array.isArray(v)) return undefined;
  const out = [...new Set(v.map((d) => (typeof d === 'number' ? d : DAY_WORDS.indexOf(String(d).trim().slice(0, 3).toLowerCase()))))];
  return out.length && out.every((d) => Number.isInteger(d) && d >= 0 && d <= 6) ? out : undefined;
}

function habitFields(p: Raw): HabitFields {
  const f: HabitFields = {};
  const name = line(p.name, 60);
  if (name) f.name = name;
  const icon = str(p.icon, 16);
  if (icon) f.icon = icon;
  const target = num(p.target);
  if (target !== undefined && target > 0 && target <= 100_000) f.target = target;
  if (typeof p.unit === 'string') f.unit = line(p.unit, 20) ?? '';
  const step = num(p.step);
  if (step !== undefined && step > 0 && step <= 100_000) f.step = step;
  const days = weekdays(p.days);
  if (days) f.days = days;
  const per = num(p.per_week ?? p.times_per_week);
  if (per !== undefined && Number.isInteger(per) && per >= 0 && per <= 7) f.per_week = per;
  // Either on set days or so many times a week, whichever was said.
  if (days && f.per_week === undefined) f.per_week = 0;
  for (const k of ['cue', 'small', 'why'] as const) if (typeof p[k] === 'string') f[k] = line(p[k], 120) ?? '';
  if (p.remind === null || p.remind === 'off') f.remind = null;
  else if (typeof p.remind === 'string') {
    const at = TIME.test(p.remind.trim()) ? p.remind.trim() : asDayPart(p.remind);
    if (at) f.remind = at;
  }
  return f;
}
const remindWords = (r: string | null) => (r === null ? 'no reminder' : `reminder ${TIME.test(r) ? r : (PART_LABEL[r as keyof typeof PART_LABEL] ?? r)}`);
function habitWords(f: HabitFields): string {
  return list(
    [
      f.target !== undefined ? `${f.target}${f.unit ? ` ${f.unit}` : ''} a day` : f.unit ? `in ${f.unit}` : '',
      f.per_week ? `${f.per_week} time${f.per_week === 1 ? '' : 's'} a week` : f.days ? (f.days.length === 7 ? 'every day' : f.days.map((d) => DAY_SHORT[d]).join(' ')) : '',
      f.cue ? f.cue : f.cue === '' ? 'no cue' : '',
      f.small ? `or just: ${f.small}` : f.small === '' ? 'no small version' : '',
      f.why ? `why: ${f.why}` : '',
      f.remind !== undefined ? remindWords(f.remind) : '',
    ].filter(Boolean),
  );
}
export const describeHabit = (h: Habit): string => [h.target > 1 || h.unit ? `${h.target}${h.unit ? ` ${h.unit}` : ''}` : '', howOften(h)].filter(Boolean).join(', ');

function goalFields(p: Raw, c: CheckContext): GoalFields | string {
  const f: GoalFields = {};
  if (typeof p.why === 'string') f.why = line(p.why, 200) ?? '';
  if (p.target === null) f.target = null;
  else if (p.target !== undefined) {
    const t = num(p.target);
    if (t === undefined || t <= 0) return 'The number to reach has to be more than zero.';
    f.target = t;
    const money = typeof p.target === 'string' ? /[£$€¥₹]/.exec(p.target)?.[0] : undefined;
    if (money) f.unit = money;
  }
  if (typeof p.unit === 'string') f.unit = line(p.unit, 20) ?? '';
  if (p.by === null) f.by = null;
  else if (day(p.by)) f.by = day(p.by);
  if (p.habit === null) f.habit = null;
  else if (p.habit !== undefined) {
    if (!c.habits) return noAccess('habits');
    const h = pick(c.habits, p.habit, 'habit');
    if (typeof h === 'string') return h;
    f.habit = h.id;
  }
  return f;
}
function goalWords(f: GoalFields, n: Names): string {
  return list(
    [
      f.target ? withUnit(f.target, f.unit ?? '') : f.target === null ? 'no number' : f.unit ? `in ${f.unit}` : '',
      f.by ? `by ${dayLabel(f.by)}` : f.by === null ? 'no date' : '',
      f.why ? `why: ${f.why}` : '',
      f.habit ? `with the habit ${n.habit?.(f.habit) ?? f.habit}` : f.habit === null ? 'no habit' : '',
    ].filter(Boolean),
  );
}

const optTask = (m: Raw, c: CheckContext): { target_id?: string } | string => {
  const id = str(m.target_id, 80);
  return !id ? {} : c.known.has(id) ? { target_id: id } : NO_TASK;
};
/** An action on one task. */
const onTask =
  <T extends Mutation>(make: (id: string, m: Raw, c: CheckContext) => T | string) =>
  (m: Raw, c: CheckContext): T | string => {
    const id = typeof m.target_id === 'string' ? m.target_id : '';
    return c.known.has(id) ? make(id, m, c) : NO_TASK;
  };
/** An action on something with a name. */
const onNamed =
  <T extends Mutation>(kind: 'habits' | 'goals' | 'templates', what: string, make: (it: Named, m: Raw, c: CheckContext) => T | string) =>
  (m: Raw, c: CheckContext): T | string => {
    const it = pick(c[kind], flat(m)[what], what);
    return typeof it === 'string' ? it : make(it, m, c);
  };

/** Everything on a screen that can be hidden, and where it's kept in the layout. */
const HIDEABLE: [keyof Pick<Layout, 'hiddenScreens' | 'hiddenToday' | 'hiddenTools' | 'hiddenFields' | 'hiddenRow'>, string, Record<string, { label: string }>][] = [
  ['hiddenScreens', 'screen', Object.fromEntries(SCREENS.filter((x) => x !== 'today').map((x) => [x, { label: x[0].toUpperCase() + x.slice(1) }]))],
  ['hiddenToday', 'today', TODAY_PARTS],
  ['hiddenTools', 'button', TOOLS],
  ['hiddenFields', 'field', TASK_FIELDS],
  ['hiddenRow', 'row', ROW_BITS],
];
const hideKeys = HIDEABLE.flatMap(([, group, items]) => Object.keys(items).map((k) => `${group}:${k}`));
const hideLabel = (key: string) => {
  const [group, k] = key.split(':');
  const label = HIDEABLE.find((h) => h[1] === group)?.[2][k]?.label ?? k;
  return group === 'screen' ? `${label} screen` : group === 'today' ? `${label} (on Today)` : group === 'field' ? `${label} (task details)` : group === 'row' ? `${label} (in lists)` : label;
};
const only = (v: unknown, all: readonly string[]) => (Array.isArray(v) ? [...new Set(v.map((x) => String(x).trim().toLowerCase()).filter((x) => all.includes(x)))] : []);
/** The given ones swap into the places they already take up, so "Projects before Inbox" moves nothing else. */
export function reorder<T extends string>(current: T[], wanted: string[]): T[] {
  const want = wanted.filter((x): x is T => current.includes(x as T));
  let i = 0;
  return current.map((x) => (want.includes(x) ? want[i++] : x));
}
/** The layout after an UPDATE_LAYOUT. */
export function applyLayout(l: Layout, m: MutationOf<'UPDATE_LAYOUT'>): Layout {
  const next: Layout = { ...l };
  for (const [at, group] of HIDEABLE) {
    const mine = (xs: string[] | undefined) => (xs ?? []).filter((x) => x.startsWith(`${group}:`)).map((x) => x.slice(group.length + 1));
    const show = mine(m.show);
    (next as unknown as Record<string, string[]>)[at] = [...(l[at] as string[]).filter((x) => !show.includes(x)), ...mine(m.hide)];
  }
  if (m.screens) next.screens = reorder(l.screens, m.screens);
  if (m.today_order) next.todayOrder = reorder(l.todayOrder, m.today_order);
  if (m.start) {
    next.start = m.start as Layout['start'];
    // It can't open on a screen that isn't there.
    next.hiddenScreens = next.hiddenScreens.filter((x) => x !== m.start);
  }
  return cleanLayout(next);
}

export const CAPABILITIES: { [A in ActionName]: Capability<A> } = {
  // ---------- tasks ----------
  CREATE_TASK: {
    feature: 'tasks',
    kind: 'change',
    says: (o) => `{"action":"CREATE_TASK","payload":{"title":"...","start_date":"YYYY-MM-DD"|null,"due_date":"YYYY-MM-DD"|null,"due_week":"YYYY-Www"|"this_week"|"next_week"|null,"due_time":"HH:MM"|null,"due_part":${DAY_PARTS.map((p) => JSON.stringify(p)).join('|')}|null,"repeat":"<rule>"|null,"reminder":"<when>"|null,"must_not_miss":false,"in_calendar":true,"remind_at_place":"here"|"<saved place>"|null,"estimated_minutes":15,"timer":false,"urgency_score":1-5,"energy_level":"low"|"medium"|"high","category":${(o.categories?.length ? o.categories : [...CATEGORIES]).map((c) => JSON.stringify(c)).join('|')},"project":"Inbox","tags":["..."],"pipeline_state":"today"|"later"|"inbox"|"someday","status":"todo"|"doing","custom_status":"..."|null,"snooze_until":"YYYY-MM-DDTHH:MM"|null,"waits_for":["<id>"],"subtasks":["..."]}}`,
    check: (m, c) => {
      const f = taskFields(obj(m.payload), c.known, c.categories, c.now);
      if (!f.title) return 'A new task had no title.';
      const sub = steps(obj(m.payload).subtasks);
      return { action: 'CREATE_TASK', payload: { ...f, title: f.title, ...(sub.length ? { subtasks: sub } : {}) } };
    },
    label: (m, n) => {
      const w = describeWhen(m.payload);
      const opts = describeOptions(m.payload, n.task);
      return `New: ${m.payload.title}${w ? ` · ${w}` : ''}${opts.length ? ` · ${opts.join(', ')}` : ''}${m.payload.subtasks?.length ? ` · ${m.payload.subtasks.length} steps` : ''}`;
    },
  },
  UPDATE_TASK: {
    feature: 'tasks',
    kind: 'change',
    says: () => `{"action":"UPDATE_TASK","target_id":"<id from the list>","payload":{ any of the CREATE_TASK fields except subtasks, plus "remove_tags":["..."] }}`,
    check: onTask((target, m, c) => {
      const f = taskFields(obj(m.payload), c.known, c.categories, c.now);
      if (f.waits_for?.includes(target)) {
        const others = f.waits_for.filter((id) => id !== target);
        if (others.length) f.waits_for = others;
        else delete f.waits_for;
      }
      return Object.keys(f).length ? { action: 'UPDATE_TASK', target_id: target, payload: f } : 'A change to a task had nothing usable in it.';
    }),
    label: (m, n) => {
      const f = m.payload;
      const bits = [f.title ? `rename to ${q(f.title)}` : null, describeWhen(f) || null, f.estimated_minutes ? `${f.duration ?? f.estimated_minutes} min` : null, f.urgency_score ? `urgency ${f.urgency_score}` : null, f.energy_level ? `${f.energy_level} energy` : null, f.starred !== undefined ? (f.starred ? '★' : 'unstar') : null, f.tags?.length ? f.tags.map((t) => (t.startsWith('@') ? t : `#${t}`)).join(' ') : null, f.notes ? 'notes' : null, ...describeOptions(f, n.task)].filter(Boolean);
      return `Change ${n.task(m.target_id)}: ${bits.join(', ') || 'details'}`;
    },
  },
  APPEND_SUBTASKS: {
    feature: 'tasks',
    kind: 'change',
    says: () => `{"action":"APPEND_SUBTASKS","target_id":"<id>","payload":["step one","step two"]}`,
    check: onTask((target, m) => {
      const s = steps(Array.isArray(m.payload) ? m.payload : obj(m.payload).subtasks);
      return s.length ? { action: 'APPEND_SUBTASKS', target_id: target, payload: s } : 'There were no steps to add.';
    }),
    label: (m, n) => `Steps for ${n.task(m.target_id)}: ${m.payload.join(' · ')}`,
  },
  COMPLETE_TASK: { feature: 'tasks', kind: 'change', says: () => `{"action":"COMPLETE_TASK","target_id":"<id>"}`, check: onTask((target_id) => ({ action: 'COMPLETE_TASK', target_id })), label: (m, n) => `Done: ${n.task(m.target_id)}` },
  DELETE_TASK: { feature: 'tasks', kind: 'change', says: () => `{"action":"DELETE_TASK","target_id":"<id>"} — moves it to the bin; only when the user asks to delete or remove it.`, check: onTask((target_id) => ({ action: 'DELETE_TASK', target_id })), label: (m, n) => `Delete ${n.task(m.target_id)} (to the bin)` },

  // ---------- projects ----------
  CREATE_PROJECT: {
    feature: 'projects',
    kind: 'change',
    says: () => `{"action":"CREATE_PROJECT","name":"..."} — an empty project; a task's "project" also makes one.`,
    check: (m, c) => {
      const name = cleanName(flat(m).name, 40);
      if (!name || /\.\.|[\\:*?"<>|]/.test(name)) return 'A project needs a name without \\ : * ? " < > |.';
      if (c.projects?.some((p) => p.toLowerCase() === name.toLowerCase())) return `You already have a project called ${q(name)}.`;
      c.projects?.push(name);
      return { action: 'CREATE_PROJECT', name };
    },
    label: (m) => `New project: ${m.name}`,
  },
  UPDATE_PROJECT: {
    feature: 'projects',
    kind: 'change',
    says: () => `{"action":"UPDATE_PROJECT","project":"<name>","flow":"sequential"|"parallel","by":"YYYY-MM-DD"|null} — sequential = one task at a time, the rest locked.`,
    check: (m, c) => {
      const p = flat(m);
      const it = pick((c.projects ?? []).map((x) => ({ id: x, name: x })), p.project, 'project');
      if (typeof it === 'string') return it;
      const flow = p.flow === 'sequential' || p.flow === 'parallel' ? p.flow : undefined;
      const by = p.by === null ? null : day(p.by);
      return flow || by !== undefined ? { action: 'UPDATE_PROJECT', project: it.name, ...(flow ? { flow } : {}), ...(by !== undefined ? { by } : {}) } : 'A change to a project had nothing usable in it.';
    },
    label: (m) => `Project ${m.project}: ${list([m.flow === 'sequential' ? 'one task at a time' : m.flow ? 'tasks in any order' : '', m.by ? `by ${dayLabel(m.by)}` : m.by === null ? 'no date' : ''].filter(Boolean))}`,
  },

  // ---------- categories and @lists ----------
  CREATE_CONTEXT: {
    feature: 'lists',
    kind: 'change',
    says: () => `{"action":"CREATE_CONTEXT","name":"Shopping","kind":"list"} — adds a @list/@context chip on Today ("place" shows its tasks + anywhere tasks; "list" shows only its own).`,
    check: (m) => {
      const p = flat(m);
      const name = cleanName(p.name, 40);
      if (!name || !contextKey(name)) return 'A @list needs a name.';
      const k = String(p.kind ?? '').trim().toLowerCase();
      const mp = Array.isArray(p.muted_projects) ? p.muted_projects.map((x) => str(x, 60)).filter((x): x is string => !!x).slice(0, 10) : undefined;
      const mt = Array.isArray(p.muted_tags) ? tagList(p.muted_tags) : undefined;
      return { action: 'CREATE_CONTEXT', name, ...(k === 'place' || k === 'list' ? { kind: k } : {}), ...(mp ? { muted_projects: mp } : {}), ...(mt ? { muted_tags: mt } : {}) };
    },
    label: (m) => `New @${contextKey(m.name)} ${m.kind === 'list' ? 'list' : 'context'}`,
  },
  REMOVE_CONTEXT: {
    feature: 'lists',
    kind: 'change',
    says: () => `{"action":"REMOVE_CONTEXT","name":"Shopping","remove_from_tasks":true} — removes a @list/@context chip and strips @shopping from open tasks so it disappears completely.`,
    check: (m) => {
      const p = flat(m);
      const name = cleanName(p.name, 40);
      return name && contextKey(name) ? { action: 'REMOVE_CONTEXT', name, remove_from_tasks: typeof p.remove_from_tasks === 'boolean' ? p.remove_from_tasks : true } : 'It didn’t say which @list.';
    },
    label: (m) => `Remove @${contextKey(m.name)}${m.remove_from_tasks === false ? '' : ' (and untag open tasks)'}`,
  },
  CREATE_CATEGORY: {
    feature: 'lists',
    kind: 'change',
    says: () => `{"action":"CREATE_CATEGORY","name":"Shopping"} — adds a new task category (you can use it in "category" right away in the same reply).`,
    check: (m, c) => {
      const name = cleanName(flat(m).name, 40);
      if (!name) return 'A category needs a name.';
      if (!c.categories.some((x) => x.toLowerCase() === name.toLowerCase())) c.categories.push(name);
      return { action: 'CREATE_CATEGORY', name };
    },
    label: (m) => `New category ${q(m.name)}`,
  },
  REMOVE_CATEGORY: {
    feature: 'lists',
    kind: 'change',
    says: () => `{"action":"REMOVE_CATEGORY","name":"Shopping"} — removes a task category (can't remove the last one).`,
    check: (m) => {
      const name = cleanName(flat(m).name, 40);
      return name ? { action: 'REMOVE_CATEGORY', name } : 'It didn’t say which category.';
    },
    label: (m) => `Remove category ${q(m.name)}`,
  },

  // ---------- habits ----------
  CREATE_HABIT: {
    feature: 'habits',
    kind: 'change',
    says: () => `{"action":"CREATE_HABIT","payload":{"name":"Drink water","icon":"💧","target":8,"unit":"glasses","step":1,"days":["mon","wed"]|"weekdays"|"daily","per_week":3,"cue":"After I brush my teeth","small":"one glass","why":"...","remind":"08:00"|"morning"|"before_bed"|null}} — only name is needed. target/unit only when there's an amount per day. per_week = that many times a week on any days; otherwise days (default every day). small = the version for a bad day.`,
    check: (m, c) => {
      const f = habitFields(obj(m.payload));
      if (!f.name) return 'A habit needs a name.';
      if (taken(c.habits, f.name)) return `You already have a habit called ${q(f.name)}.`;
      nowThere(c.habits, f.name);
      return { action: 'CREATE_HABIT', payload: { ...f, name: f.name } };
    },
    label: (m) => {
      const w = habitWords({ ...m.payload, ...(m.payload.days || m.payload.per_week ? {} : { days: [0, 1, 2, 3, 4, 5, 6] }) });
      return `New habit: ${m.payload.name}${w ? ` · ${w}` : ''}`;
    },
  },
  UPDATE_HABIT: {
    feature: 'habits',
    kind: 'change',
    says: () => `{"action":"UPDATE_HABIT","habit":"<id>","payload":{ any CREATE_HABIT fields }}`,
    check: onNamed('habits', 'habit', (h, m) => {
      const payload = habitFields(obj(m.payload));
      return Object.keys(payload).length ? { action: 'UPDATE_HABIT', habit: h.id, payload } : 'A change to a habit had nothing usable in it.';
    }),
    label: (m, n) => `Change ${n.habit?.(m.habit) ?? m.habit}: ${list([m.payload.name ? `rename to ${q(m.payload.name)}` : '', m.payload.icon ? m.payload.icon : '', habitWords(m.payload)].filter(Boolean)) || 'details'}`,
  },
  LOG_HABIT: {
    feature: 'habits',
    kind: 'change',
    says: () => `{"action":"LOG_HABIT","habit":"<id>","value":5|"done"|"not_done"|"small"|"rest","date":"YYYY-MM-DD"} — value is the day's total ("I've had five glasses today" = 5); use "add":1 instead for "another one". rest = skipped on purpose. date only for another day.`,
    check: onNamed('habits', 'habit', (h, m, c) => {
      const p = flat(m);
      const date = p.date === undefined || p.date === null ? undefined : day(p.date);
      if (p.date && !date) return 'It gave a day I couldn’t read.';
      if (date && date > ymdOf(c.now)) return 'A habit can’t be logged for a day that hasn’t come yet.';
      const at = date ? { date } : {};
      const add = num(p.add);
      if (add !== undefined && add !== 0) return { action: 'LOG_HABIT', habit: h.id, add, ...at };
      const v = typeof p.value === 'string' ? p.value.trim().toLowerCase().replace(/[\s-]+/g, '_') : p.value;
      const amount = num(v);
      if (amount !== undefined) return amount >= 0 ? { action: 'LOG_HABIT', habit: h.id, value: amount, ...at } : 'An amount can’t be less than zero.';
      if (v === undefined || v === true || v === 'done' || v === 'true') return { action: 'LOG_HABIT', habit: h.id, value: true, ...at };
      if (v === false || v === 'not_done' || v === 'false') return { action: 'LOG_HABIT', habit: h.id, value: false, ...at };
      return v === 'small' || v === 'rest' ? { action: 'LOG_HABIT', habit: h.id, value: v, ...at } : 'It didn’t say what to log.';
    }),
    label: (m, n) => `${n.habit?.(m.habit) ?? m.habit}: ${m.add !== undefined ? `${m.add > 0 ? '+' : ''}${m.add}` : m.value === true ? 'done' : m.value === false ? 'not done' : m.value === 'small' ? 'the small version' : m.value === 'rest' ? 'rest day' : m.value} ${m.date ? dayLabel(m.date).toLowerCase() : 'today'}`,
  },
  PAUSE_HABIT: {
    feature: 'habits',
    kind: 'change',
    says: () => `{"action":"PAUSE_HABIT","habit":"<id>","until":"YYYY-MM-DD"} — until = the day it starts again; leave it out for "until I say so". Paused days never count against the streak.`,
    check: onNamed('habits', 'habit', (h, m, c) => {
      const p = flat(m);
      const until = day(p.until);
      if (p.until && !until) return 'It gave a day I couldn’t read.';
      return until && until <= ymdOf(c.now) ? 'The day to start again has to be after today.' : { action: 'PAUSE_HABIT', habit: h.id, ...(until ? { until } : {}) };
    }),
    label: (m, n) => `Pause ${n.habit?.(m.habit) ?? m.habit}${m.until ? ` until ${dayLabel(m.until)}` : ''}`,
  },
  RESUME_HABIT: { feature: 'habits', kind: 'change', says: () => `{"action":"RESUME_HABIT","habit":"<id>"}`, check: onNamed('habits', 'habit', (h) => ({ action: 'RESUME_HABIT', habit: h.id })), label: (m, n) => `Carry on with ${n.habit?.(m.habit) ?? m.habit}` },
  DELETE_HABIT: { feature: 'habits', kind: 'change', says: () => `{"action":"DELETE_HABIT","habit":"<id>"} — only when the user asks to delete it.`, check: onNamed('habits', 'habit', (h) => ({ action: 'DELETE_HABIT', habit: h.id })), label: (m, n) => `Delete the habit ${n.habit?.(m.habit) ?? m.habit}` },
  GET_HABIT_PROGRESS: {
    feature: 'habits',
    kind: 'answer',
    says: () => `{"action":"GET_HABIT_PROGRESS","habit":"<id>"} — the app shows streaks and the last two weeks under your reply; without "habit", for all of them.`,
    check: (m, c) => {
      const ref = flat(m).habit;
      if (!ref) return { action: 'GET_HABIT_PROGRESS' };
      const h = pick(c.habits, ref, 'habit');
      return typeof h === 'string' ? h : { action: 'GET_HABIT_PROGRESS', habit: h.id };
    },
    label: (m, n) => (m.habit ? `How ${n.habit?.(m.habit) ?? m.habit} is going` : 'How your habits are going'),
  },

  // ---------- goals ----------
  CREATE_GOAL: {
    feature: 'goals',
    kind: 'change',
    says: () => `{"action":"CREATE_GOAL","name":"Read 20 books","payload":{"why":"...","target":20,"unit":"books"|"£","by":"YYYY-MM-DD","habit":"<habit id, or the name of one made in this reply>","milestones":["Finish first book"]}} — only name is needed; target only when there's a number to reach. Up to 40 characters for the name.`,
    check: (m, c) => {
      const p = flat(m);
      const name = cleanName(p.name, 40);
      if (!name) return 'A goal needs a name.';
      if (taken(c.goals, name)) return `You already have a goal called ${q(name)}.`;
      const f = goalFields(p, c);
      if (typeof f === 'string') return f;
      nowThere(c.goals, name);
      const milestones = steps(p.milestones);
      return { action: 'CREATE_GOAL', name, payload: { ...f, ...(milestones.length ? { milestones } : {}) } };
    },
    label: (m, n) => [`New goal: ${m.name}`, goalWords(m.payload, n), m.payload.milestones?.length ? `${m.payload.milestones.length} milestone${m.payload.milestones.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · '),
  },
  UPDATE_GOAL: {
    feature: 'goals',
    kind: 'change',
    says: () => `{"action":"UPDATE_GOAL","goal":"<name>","payload":{"why","target","unit","by","habit"}} — null clears target, by or habit. "habit" links one ("link my reading habit to my reading goal").`,
    check: onNamed('goals', 'goal', (g, m, c) => {
      const f = goalFields(obj(m.payload), c);
      return typeof f === 'string' ? f : Object.keys(f).length ? { action: 'UPDATE_GOAL', goal: g.id, payload: f } : 'A change to a goal had nothing usable in it.';
    }),
    label: (m, n) => `Goal ${m.goal}: ${goalWords(m.payload, n) || 'details'}`,
  },
  LOG_GOAL: {
    feature: 'goals',
    kind: 'change',
    says: () => `{"action":"LOG_GOAL","goal":"<name>","amount":200,"note":"..."} — amount adds to the total (negative takes away); use "total" instead when the user says what the total is now. A note alone is fine.`,
    check: onNamed('goals', 'goal', (g, m) => {
      const p = flat(m);
      const amount = num(p.amount);
      const total = num(p.total);
      const note = line(p.note, 500);
      return amount || total !== undefined || note ? { action: 'LOG_GOAL', goal: g.id, ...(amount ? { amount } : total !== undefined ? { total } : {}), ...(note ? { note } : {}) } : 'It didn’t say what to log.';
    }),
    label: (m) => `Goal ${m.goal}: ${[m.amount ? `${m.amount > 0 ? '+' : '−'}${Math.abs(m.amount)}` : m.total !== undefined ? `now at ${m.total}` : '', m.note ?? ''].filter(Boolean).join(' · ')}`,
  },
  ADD_MILESTONES: {
    feature: 'goals',
    kind: 'change',
    says: () => `{"action":"ADD_MILESTONES","goal":"<name>","milestones":["Reach £1,000"]}`,
    check: onNamed('goals', 'goal', (g, m) => {
      const p = flat(m);
      const milestones = steps(Array.isArray(p.milestones) ? p.milestones : [p.milestone]);
      return milestones.length ? { action: 'ADD_MILESTONES', goal: g.id, milestones } : 'There was no milestone to add.';
    }),
    label: (m) => `Milestone${m.milestones.length === 1 ? '' : 's'} for ${m.goal}: ${m.milestones.join(' · ')}`,
  },
  SET_MILESTONE: {
    feature: 'goals',
    kind: 'change',
    says: () => `{"action":"SET_MILESTONE","goal":"<name>","milestone":"<its text>","done":true}`,
    check: onNamed('goals', 'goal', (g, m) => {
      const p = flat(m);
      const milestone = line(p.milestone, 200);
      return milestone ? { action: 'SET_MILESTONE', goal: g.id, milestone, done: p.done !== false } : 'It didn’t say which milestone.';
    }),
    label: (m) => `${m.done ? '🏁' : 'Not reached yet:'} ${m.milestone} (${m.goal})`,
  },
  DELETE_GOAL: { feature: 'goals', kind: 'change', says: () => `{"action":"DELETE_GOAL","goal":"<name>"} — removes the goal and its log; the project and its tasks stay. Only when asked.`, check: onNamed('goals', 'goal', (g) => ({ action: 'DELETE_GOAL', goal: g.id })), label: (m) => `Remove the goal ${m.goal} (its tasks stay)` },
  GET_GOAL_PROGRESS: {
    feature: 'goals',
    kind: 'answer',
    says: () => `{"action":"GET_GOAL_PROGRESS","goal":"<name>"} — the app shows progress and the pace needed under your reply; without "goal", for all of them.`,
    check: (m, c) => {
      const ref = flat(m).goal;
      if (!ref) return { action: 'GET_GOAL_PROGRESS' };
      const g = pick(c.goals, ref, 'goal');
      return typeof g === 'string' ? g : { action: 'GET_GOAL_PROGRESS', goal: g.id };
    },
    label: (m) => (m.goal ? `How ${m.goal} is going` : 'How your goals are going'),
  },

  // ---------- templates ----------
  CREATE_TEMPLATE: {
    feature: 'templates',
    kind: 'change',
    says: () => `{"action":"CREATE_TEMPLATE","name":"Packing list","items":["Passport","Phone charger"]}`,
    check: (m, c) => {
      const p = flat(m);
      const name = line(p.name, 60);
      const items = templateItems(p.items);
      if (!name || !items.length) return 'A template needs a name and at least one item.';
      if (taken(c.templates, name)) return `You already have a template called ${q(name)}.`;
      nowThere(c.templates, name);
      return { action: 'CREATE_TEMPLATE', name, items };
    },
    label: (m) => `New template: ${m.name} · ${m.items.length} item${m.items.length === 1 ? '' : 's'}`,
  },
  UPDATE_TEMPLATE: {
    feature: 'templates',
    kind: 'change',
    says: () => `{"action":"UPDATE_TEMPLATE","template":"<name>","name":"<new name>","add":["..."],"remove":["..."],"items":["the whole new list"]} — use add/remove for small changes. Tasks already made from it stay as they are.`,
    check: onNamed('templates', 'template', (t, m) => {
      const { name: rename, items: all, add: plus, remove: minus } = flat(m);
      const name = line(rename, 60);
      const items = templateItems(all);
      const add = templateItems(plus);
      const remove = templateItems(minus);
      return name || items.length || add.length || remove.length ? { action: 'UPDATE_TEMPLATE', template: t.name, ...(name ? { name } : {}), ...(items.length ? { items } : {}), ...(add.length ? { add } : {}), ...(remove.length ? { remove } : {}) } : 'A change to a template had nothing usable in it.';
    }),
    label: (m) => `Template ${m.template}: ${list([m.name ? `rename to ${q(m.name)}` : '', m.items ? `${m.items.length} items` : '', m.add ? `add ${m.add.join(', ')}` : '', m.remove ? `remove ${m.remove.join(', ')}` : ''].filter(Boolean))}`,
  },
  DELETE_TEMPLATE: { feature: 'templates', kind: 'change', says: () => `{"action":"DELETE_TEMPLATE","template":"<name>"} — only when asked.`, check: onNamed('templates', 'template', (t) => ({ action: 'DELETE_TEMPLATE', template: t.name })), label: (m) => `Delete the template ${m.template}` },
  USE_TEMPLATE: {
    feature: 'templates',
    kind: 'change',
    says: () => `{"action":"USE_TEMPLATE","template":"<name>","title":"Pack for Rome","due_date":"YYYY-MM-DD"} — a new Inbox task with its steps (title and due_date are optional); or with "target_id":"<id>" its steps are added to that task.`,
    check: onNamed('templates', 'template', (t, m, c) => {
      const p = flat(m);
      const on = optTask(p, c);
      if (typeof on === 'string') return on;
      const title = line(p.title, 200);
      const due = day(p.due_date);
      return { action: 'USE_TEMPLATE', template: t.name, ...on, ...(title && !on.target_id ? { title } : {}), ...(due && !on.target_id ? { due_date: due } : {}) };
    }),
    label: (m, n) => (m.target_id ? `Add the steps of ${m.template} to ${n.task(m.target_id)}` : `New from the template ${m.template}${m.title ? `: ${m.title}` : ''}${m.due_date ? ` · ${dayLabel(m.due_date).toLowerCase()}` : ''}`),
  },
  SAVE_AS_TEMPLATE: {
    feature: 'templates',
    kind: 'change',
    says: () => `{"action":"SAVE_AS_TEMPLATE","target_id":"<id>","name":"..."} — keeps a task's steps as a template.`,
    check: onTask((target_id, m) => {
      const name = line(flat(m).name, 60);
      return { action: 'SAVE_AS_TEMPLATE', target_id, ...(name ? { name } : {}) };
    }),
    label: (m, n) => `Save the steps of ${n.task(m.target_id)} as a template${m.name ? `: ${m.name}` : ''}`,
  },

  // ---------- timers ----------
  START_TIMER: {
    feature: 'timers',
    kind: 'change',
    says: () => `{"action":"START_TIMER","target_id":"<id>","minutes":25} — starts now; minutes defaults to the task's length. With no task for it, give "title" instead and one is made for today.`,
    check: (m, c) => {
      const p = flat(m);
      const on = optTask(p, c);
      if (typeof on === 'string') return on;
      const title = line(p.title, 200);
      if (!on.target_id && !title) return 'It didn’t say what the timer is for.';
      const minutes = wholeMinutes(p.minutes, 24 * 60);
      return p.minutes !== undefined && p.minutes !== null && !minutes ? 'A timer can be from 1 minute to 24 hours.' : { action: 'START_TIMER', ...(on.target_id ? on : { title }), ...(minutes ? { minutes } : {}) };
    },
    label: (m, n) => `Start a timer: ${m.target_id ? n.task(m.target_id) : m.title}${m.minutes ? ` · ${m.minutes} min` : ''}`,
  },
  PAUSE_TIMER: { feature: 'timers', kind: 'change', says: () => `{"action":"PAUSE_TIMER","target_id":"<id>"} — for this and the next three, leave target_id out when only one timer is on.`, check: (m, c) => timerOn('PAUSE_TIMER', m, c), label: (m, n) => `Pause the timer${m.target_id ? `: ${n.task(m.target_id)}` : ''}` },
  RESUME_TIMER: { feature: 'timers', kind: 'change', says: () => `{"action":"RESUME_TIMER","target_id":"<id>"}`, check: (m, c) => timerOn('RESUME_TIMER', m, c), label: (m, n) => `Carry on with the timer${m.target_id ? `: ${n.task(m.target_id)}` : ''}` },
  ADD_TIMER_TIME: {
    feature: 'timers',
    kind: 'change',
    says: () => `{"action":"ADD_TIMER_TIME","minutes":10,"target_id":"<id>"}`,
    check: (m, c) => {
      const p = flat(m);
      const on = optTask(p, c);
      const minutes = wholeMinutes(p.minutes, 600);
      return typeof on === 'string' ? on : minutes ? { action: 'ADD_TIMER_TIME', minutes, ...on } : 'It didn’t say how many minutes to add.';
    },
    label: (m, n) => `${m.minutes} more minutes${m.target_id ? ` for ${n.task(m.target_id)}` : ' on the timer'}`,
  },
  STOP_TIMER: { feature: 'timers', kind: 'change', says: () => `{"action":"STOP_TIMER","target_id":"<id>"} — stops it without finishing the task (use COMPLETE_TASK if they're done).`, check: (m, c) => timerOn('STOP_TIMER', m, c), label: (m, n) => `Stop the timer${m.target_id ? `: ${n.task(m.target_id)}` : ''}` },
  GET_TIMERS: { feature: 'timers', kind: 'answer', says: () => `{"action":"GET_TIMERS"} — the app shows what's running and how long is left, to the second. Use it for "how much time is left?".`, check: () => ({ action: 'GET_TIMERS' }), label: () => 'Your timers' },

  // ---------- planning ----------
  GET_DAY_PLAN: { feature: 'planning', kind: 'answer', says: () => `{"action":"GET_DAY_PLAN"} — the app shows its own plan for the rest of today: free time, work left, what to keep and what can wait. Nothing moves.`, check: () => ({ action: 'GET_DAY_PLAN' }), label: () => 'The rest of today' },
  PLAN_REST_OF_DAY: {
    feature: 'planning',
    kind: 'change',
    says: () => `{"action":"PLAN_REST_OF_DAY","relax_minutes":60,"keep":["<id>"],"move":["<id>"]} — moves what doesn't fit to the next day with room, deadlines and starred tasks stay. relax_minutes keeps that much free; keep and move are for tasks the user named (or, if they're tired, demanding ones that can wait).`,
    check: (m, c) => {
      const p = flat(m);
      const ids = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && c.known.has(x)))] : []);
      const relax = wholeMinutes(p.relax_minutes, 12 * 60);
      const [keep, move] = [ids(p.keep), ids(p.move)];
      return { action: 'PLAN_REST_OF_DAY', ...(relax ? { relax_minutes: relax } : {}), ...(keep.length ? { keep } : {}), ...(move.length ? { move } : {}) };
    },
    label: (m, n) => `Plan the rest of today${m.relax_minutes ? `, with ${m.relax_minutes} min to relax` : ''}${m.keep ? ` · keep ${m.keep.map(n.task).join(', ')}` : ''}${m.move ? ` · move ${m.move.map(n.task).join(', ')}` : ''}`,
  },

  // ---------- layout ----------
  UPDATE_LAYOUT: {
    feature: 'layout',
    kind: 'change',
    says: () => `{"action":"UPDATE_LAYOUT","hide":["screen:habits"],"show":["today:briefing"],"screens":["projects","inbox"],"today_order":["list","fixed"],"start":"calendar"} — hide and show take: ${hideKeys.join(', ')}. screens and today_order: just the ones to put in a new order (screens: ${SCREENS.join(', ')}; today_order: ${TODAY_LISTS.join(', ')}). start = the screen Hacer opens on.`,
    check: (m) => {
      const p = flat(m);
      const hide = only(p.hide, hideKeys);
      const show = only(p.show, hideKeys).filter((x) => !hide.includes(x));
      const screens = only(p.screens, SCREENS);
      const today = only(p.today_order, TODAY_LISTS);
      const start = only([p.start], SCREENS)[0];
      const out: MutationOf<'UPDATE_LAYOUT'> = { action: 'UPDATE_LAYOUT', ...(hide.length ? { hide } : {}), ...(show.length ? { show } : {}), ...(screens.length > 1 ? { screens } : {}), ...(today.length > 1 ? { today_order: today } : {}), ...(start ? { start } : {}) };
      return Object.keys(out).length > 1 ? out : 'That isn’t something the layout can change.';
    },
    label: (m) =>
      `Layout: ${list(
        [
          m.hide ? `hide ${m.hide.map(hideLabel).join(', ')}` : '',
          m.show ? `show ${m.show.map(hideLabel).join(', ')}` : '',
          m.screens ? `screens in the order ${m.screens.join(', ')}` : '',
          m.today_order ? `Today in the order ${m.today_order.join(', ')}` : '',
          m.start ? `open on ${m.start[0].toUpperCase()}${m.start.slice(1)}` : '',
        ].filter(Boolean),
      )}`,
  },
  USE_LAYOUT: {
    feature: 'layout',
    kind: 'change',
    says: () => `{"action":"USE_LAYOUT","layout":${WORKFLOWS.map((w) => JSON.stringify(w.id)).join('|')}} — replaces the whole layout. everything = the default ("restore my default layout").`,
    check: (m) => {
      const id = String(flat(m).layout ?? '').trim().toLowerCase();
      const w = WORKFLOWS.find((x) => x.id === (id === 'default' ? 'everything' : id));
      return w ? { action: 'USE_LAYOUT', layout: w.id } : 'There’s no layout with that name.';
    },
    label: (m) => `Layout: ${WORKFLOWS.find((w) => w.id === m.layout)?.title ?? m.layout}`,
  },

  // ---------- the app ----------
  UPDATE_SETTINGS: {
    feature: 'app',
    kind: 'change',
    says: () => `{"action":"UPDATE_SETTINGS","payload":{"reminders.defaultBefore":15,"theme":"night"}} — any setting keys listed below, with allowed values.`,
    check: (m) => {
      const payload = checkSettings(obj(m.payload));
      return Object.keys(payload).length ? { action: 'UPDATE_SETTINGS', payload } : 'That isn’t a setting I can change, or not to that value.';
    },
    label: (m) => `Settings: ${describeSettings(m.payload)}`,
  },
  SET_AI_KEY: {
    feature: 'app',
    kind: 'once',
    says: () => `{"action":"SET_AI_KEY","provider":"groq"} — the app asks the user to paste the key on this device. Never ask the user to type a key into this chat; if they do, the app keeps it out of your messages.`,
    check: (m) => aiProvider('SET_AI_KEY', m),
    label: (m) => `Add a ${AI_PROVIDERS[m.provider] ?? m.provider} key (you paste it on this device)`,
  },
  REMOVE_AI_KEY: { feature: 'app', kind: 'once', confirm: true, says: () => `{"action":"REMOVE_AI_KEY","provider":"groq"} — deletes that key from this device (the user taps to confirm).`, check: (m) => aiProvider('REMOVE_AI_KEY', m), label: (m) => `Remove the ${AI_PROVIDERS[m.provider] ?? m.provider} key from this device (can’t be undone)` },
  SYNC_NOW: { feature: 'app', kind: 'once', says: () => `{"action":"SYNC_NOW"} — sync with the cloud now (only if connected).`, check: () => ({ action: 'SYNC_NOW' }), label: () => 'Sync now' },
  OPEN_SETTINGS: {
    feature: 'app',
    kind: 'once',
    says: () => `{"action":"OPEN_SETTINGS","section":"${Object.keys(SETTINGS_SECTIONS).join('|')}"} — for things that need the user: signing in to Dropbox, Google Drive or GitHub, encryption passphrases, backups and importing files, choosing which calendar, what you're allowed to see (assistant).`,
    check: (m) => {
      const section = String(flat(m).section ?? '').trim().toLowerCase();
      return { action: 'OPEN_SETTINGS', section: section in SETTINGS_SECTIONS ? section : 'help' };
    },
    label: (m) => `Open Settings › ${SETTINGS_SECTIONS[m.section] ?? 'Help'}`,
  },
};

function ymdOf(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function templateItems(v: unknown): string[] {
  return Array.isArray(v) ? [...new Set(v.map((x) => line(x, 200)).filter((x): x is string => !!x))].slice(0, 100) : [];
}
function aiProvider<A extends 'SET_AI_KEY' | 'REMOVE_AI_KEY'>(action: A, m: Raw): { action: A; provider: string } | string {
  const provider = String(flat(m).provider ?? '').trim().toLowerCase();
  return provider in AI_PROVIDERS ? { action, provider } : 'That isn’t an AI provider Hacer works with.';
}
function timerOn<A extends 'PAUSE_TIMER' | 'RESUME_TIMER' | 'STOP_TIMER'>(action: A, m: Raw, c: CheckContext): { action: A; target_id?: string } | string {
  const on = optTask(flat(m), c);
  return typeof on === 'string' ? on : { action, ...on };
}

// ---------- using the list ----------

const isAction = (a: string): a is ActionName => Object.prototype.hasOwnProperty.call(CAPABILITIES, a);
const capabilityOf = (m: Mutation) => CAPABILITIES[m.action] as unknown as Capability<ActionName>;

/** One change the model asked for: ready to carry out, or why it can't be. */
export function checkMutation(raw: unknown, c: CheckContext): Mutation | string {
  const m = obj(raw);
  const action = typeof m.action === 'string' ? m.action.trim().toUpperCase() : '';
  if (!isAction(action)) return action ? `Hacer has no ${q(action.toLowerCase().replace(/_/g, ' '))}.` : 'It asked for something without saying what.';
  const cap = CAPABILITIES[action];
  const need = FEATURES[cap.feature].access;
  if (need && c.access && !c.access[need]) return noAccess(need);
  return cap.check(m, c);
}

export const describeMutation = (m: Mutation, titleOf: (id: string) => string, habitOf?: (ref: string) => string): string => capabilityOf(m).label(m as never, { task: titleOf, habit: habitOf });
/** Changes that can't be undone: never applied without a tap, even with auto-apply on. */
export const needsTap = (m: Mutation): boolean => !!capabilityOf(m).confirm;
/** Looks something up and changes nothing, so it never waits for a tap. */
export const isAnswer = (m: Mutation): boolean => capabilityOf(m).kind === 'answer';
export const featureOf = (m: Mutation): Feature => capabilityOf(m).feature;

/** The features the model hears about: all of them in the chat, the ones that make or log things for a voice note. */
export const featuresFor = (o: PromptOptions): Feature[] => (Object.keys(FEATURES) as Feature[]).filter((f) => (o.settings !== undefined || !FEATURES[f].chatOnly) && !(FEATURES[f].access && o.access && !o.access[FEATURES[f].access!]));

/** The part of the instructions that says what it can do, made from the list above. */
export function capabilityPrompt(o: PromptOptions): string {
  const on = featuresFor(o);
  const hidden = (Object.keys(ACCESS) as AccessKey[]).filter((k) => o.access && !o.access[k]);
  const actions = (Object.values(CAPABILITIES) as Capability<ActionName>[]).filter((c) => on.includes(c.feature)).map((c) => c.says(o));
  const notes = on.map((f) => FEATURES[f].notes?.(o)).filter(Boolean);
  return `Each mutation is one of:
${actions.join('\n')}
Leave out fields you aren't setting. Refer to habits by id and to goals, templates and projects by name, exactly as listed; something you create in this reply can be used in later mutations by its name.
${notes.join('\n')}${hidden.length ? `\nHidden from you by the user's choice: ${hidden.map((k) => ACCESS[k].label.toLowerCase()).join(', ')}. If they ask about these, say they can allow it in Settings › Assistant; don't guess.` : ''}`;
}
