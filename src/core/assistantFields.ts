// What the assistant can set on a task, and the checks a model's reply has to pass. Nothing the model writes
// reaches a file without going through here.
import { MINUTES, type Category, type Energy, type Minutes } from './types';
import { asDayPart, PART_LABEL, type DayPart } from './dayparts';
import { dayLabel, parseQuickAdd } from './nlp';
import { describeRec, formatRec, isWeekBasedRec, parseRec, repeatStart } from './recurrence';
import { addWeeks, currentWeek, isValidWeek, weekLabel } from './dates';

export type AssistantPipeline = 'today' | 'later' | 'inbox' | 'someday';

/** The "Must not miss (full-screen alarm)" switch in task details. */
export const NAG_TAG = 'nag';

export interface TaskFields {
  title?: string;
  due_date?: string | null;
  /** Optional defer/start date ("YYYY-MM-DD"); null clears. */
  start_date?: string | null;
  /** Flexible week without a specific day ("YYYY-Www", e.g. "2026-W51"); null clears. */
  due_week?: string | null;
  due_time?: string | null;
  /** "before_bed", "end_of_day"…: a part of the day instead of a time. */
  due_part?: DayPart | null;
  estimated_minutes?: Minutes;
  /** Exact length when it isn't one of the sizes. */
  duration?: number;
  /** Starts by itself at its time, counts down and goes off. */
  timer?: boolean;
  urgency_score?: number;
  energy_level?: Energy | null;
  project?: string;
  tags?: string[];
  notes?: string;
  starred?: boolean;
  pipeline_state?: AssistantPipeline;
  /** Repeat rule as stored in the file ("weekly:mon", "every:2w"…); null stops repeating. */
  repeat?: string | null;
  /** "YYYY-MM-DDTHH:MM", an offset from the task's time ("0", "-15m"), "off", or null for the default. */
  reminder?: string | null;
  must_not_miss?: boolean;
  status?: 'todo' | 'doing';
  custom_status?: string | null;
  /** Hidden until this local moment ("YYYY-MM-DDTHH:MM"); null wakes it. */
  snooze_until?: string | null;
  category?: Category;
  remove_tags?: string[];
  /** Ids of tasks that must be done first; [] clears. */
  waits_for?: string[];
  /** Put it in (true) or take it out of (false) the user's calendar. */
  in_calendar?: boolean;
  /** Remind on arriving at a place: "here" (this device's location) or a saved place's name; null stops it. */
  remind_at_place?: string | null;
}

// ---------- checks ----------

export const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
export const MOMENT = /^(\d{4}-\d{2}-\d{2})[T ](([01]\d|2[0-3]):[0-5]\d)(?::\d{2})?$/i;
export const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
export const tagList = (v: unknown[]) => v.map((t) => str(t, 30)?.replace(/^#/, '').replace(/\s+/g, '-').toLowerCase()).filter((t): t is string => !!t).slice(0, 8);

/** "2026-12-14T09:00" (seconds dropped), or undefined. */
export function moment(v: unknown): string | undefined {
  const m = typeof v === 'string' ? MOMENT.exec(v.trim()) : null;
  return m ? `${m[1]}T${m[2]}` : undefined;
}

/** A repeat rule in the file's format. Also takes plain words ("every Monday") the way quick add does. */
export function repeatRule(v: unknown): string | undefined {
  if (typeof v !== 'string' || !v.trim()) return undefined;
  const r = parseRec(v.trim().toLowerCase().replace(/\s+/g, ''));
  if (r) return formatRec(r);
  return parseQuickAdd(`x ${v.trim().slice(0, 80)}`).recurrence ?? undefined;
}

/** A reminder the app understands (see reminders.ts), null for the default, or undefined if unusable. */
export function reminderValue(v: unknown, due?: string | null): string | null | undefined {
  if (v === null) return null;
  if (typeof v !== 'string') return undefined;
  const s = v.trim().toLowerCase();
  if (s === 'off' || s === 'none' || s === 'never') return 'off';
  if (s === 'default') return null;
  const abs = moment(v);
  if (abs) return abs;
  if (TIME.test(s)) return due ? `${due}T${s}` : undefined;
  const o = /^([+-]?)(\d{1,5})\s*(m|mins?|minutes?|h|hrs?|hours?)?(?:\s+before)?$/.exec(s);
  if (!o) return undefined;
  const mins = +o[2] * (o[3]?.startsWith('h') ? 60 : 1);
  if (mins > 7 * 24 * 60) return undefined;
  return mins === 0 ? '0' : `${o[1] === '-' || /before$/.test(s) ? '-' : ''}${mins}m`;
}

/** "this_week", "next_week", or ISO week "2026-W51" (null clears, undefined if unusable). */
export function weekValue(v: unknown, now = new Date()): string | null | undefined {
  if (v === null) return null;
  if (typeof v !== 'string') return undefined;
  const s = v.trim().toLowerCase();
  if (!s) return undefined;
  if (s === 'this_week' || s === 'this week' || s === 'current' || s === 'this') return currentWeek(now);
  if (s === 'next_week' || s === 'next week' || s === 'next') return addWeeks(currentWeek(now), 1) ?? undefined;
  const up = v.trim().toUpperCase();
  return isValidWeek(up) ? up : undefined;
}

export const cleanName = (v: unknown, max = 40) => {
  const s = str(v, max)?.replace(/^[@#]+/, '').replace(/\s+/g, ' ').trim();
  return s && !/[\r\n]/.test(s) ? s : undefined;
};

export function taskFields(p: Record<string, unknown>, known: Set<string>, allowedCategories: string[], now: Date): TaskFields {
  const f: TaskFields = {};
  const title = str(p.title, 200);
  if (title) f.title = title.replace(/\n/g, ' ');
  if (p.due_date === null) f.due_date = null;
  else if (typeof p.due_date === 'string' && DATE.test(p.due_date)) f.due_date = p.due_date;
  if (p.start_date === null) f.start_date = null;
  else if (typeof p.start_date === 'string' && DATE.test(p.start_date)) f.start_date = p.start_date;
  const wk = weekValue(p.due_week, now);
  if (wk !== undefined) f.due_week = wk;
  if (f.due_date && f.due_week === undefined) f.due_week = null;
  else if (f.due_week && !f.due_date) f.due_date = null;
  if (p.due_time === null) f.due_time = null;
  else if (typeof p.due_time === 'string' && TIME.test(p.due_time)) f.due_time = p.due_time;
  if (p.due_part === null) f.due_part = null;
  else {
    const part = asDayPart(p.due_part);
    if (part && !f.due_time) f.due_part = part;
  }
  const min = Number(p.estimated_minutes);
  if (Number.isFinite(min) && min > 0) f.estimated_minutes = MINUTES.reduce((a, b) => (Math.abs(b - min) < Math.abs(a - min) ? b : a));
  if (f.estimated_minutes && Math.round(min) !== f.estimated_minutes && min >= 1 && min <= 1440) f.duration = Math.round(min);
  if (typeof p.timer === 'boolean') f.timer = p.timer;
  const urg = Math.round(Number(p.urgency_score));
  if (urg >= 1 && urg <= 5) f.urgency_score = urg;
  const en = typeof p.energy_level === 'string' ? p.energy_level.toLowerCase() : '';
  if (en === 'low' || en === 'medium' || en === 'high') f.energy_level = en;
  const project = str(p.project, 80);
  if (project && !/\.\.|[\\:*?"<>|]/.test(project)) f.project = project.replace(/^\/+|\/+$/g, '');
  if (Array.isArray(p.tags)) f.tags = tagList(p.tags);
  const notes = str(p.notes, 2000);
  if (notes) f.notes = notes;
  if (typeof p.starred === 'boolean') f.starred = p.starred;
  const ps = typeof p.pipeline_state === 'string' ? p.pipeline_state.toLowerCase() : '';
  if (ps === 'today' || ps === 'later' || ps === 'inbox' || ps === 'someday') f.pipeline_state = ps;
  // Repeats, reminders and the rest of task details.
  const rep = 'repeat' in p ? p.repeat : p.recurrence;
  if (rep === null) f.repeat = null;
  else {
    const rule = repeatRule(rep);
    if (rule) f.repeat = rule;
    // Show (and keep) the day it really starts: "weekly:mon" from a Wednesday is the next Monday.
    // Flexible weekly tasks (due_week without due_date) stay week-scoped.
    if (rule && f.due_date && !(f.due_week && isWeekBasedRec(rule))) f.due_date = repeatStart(rule, f.due_date, null);
  }
  const rem = reminderValue(p.reminder, f.due_date);
  if (rem !== undefined) f.reminder = rem;
  if (typeof p.must_not_miss === 'boolean') f.must_not_miss = p.must_not_miss;
  const st = typeof p.status === 'string' ? p.status.toLowerCase() : '';
  if (st === 'todo' || st === 'doing') f.status = st;
  if (p.custom_status === null) f.custom_status = null;
  else {
    const cs = str(p.custom_status, 40);
    if (cs) f.custom_status = cs.replace(/\n/g, ' ');
  }
  if (p.snooze_until === null) f.snooze_until = null;
  else {
    const until = moment(p.snooze_until);
    if (until) f.snooze_until = until;
  }
  const cat = typeof p.category === 'string' ? p.category.trim().toLowerCase() : '';
  const category = allowedCategories.find((c) => c.toLowerCase() === cat);
  if (category) f.category = category;
  if (Array.isArray(p.remove_tags)) {
    const rt = tagList(p.remove_tags);
    if (rt.length) f.remove_tags = rt;
  }
  if (Array.isArray(p.waits_for)) {
    // [] clears; a list of only unknown ids is ignored rather than clearing.
    const ids = [...new Set(p.waits_for.filter((id): id is string => typeof id === 'string' && known.has(id)))].slice(0, 10);
    if (ids.length || !p.waits_for.length) f.waits_for = ids;
  }
  if (typeof p.in_calendar === 'boolean') f.in_calendar = p.in_calendar;
  if (p.remind_at_place === null) f.remind_at_place = null;
  else {
    const place = str(p.remind_at_place, 60);
    if (place) f.remind_at_place = place.replace(/\n/g, ' ');
  }
  return f;
}

export const steps = (v: unknown) => (Array.isArray(v) ? v.map((s) => str(s, 200)?.replace(/\n/g, ' ')).filter((s): s is string => !!s).slice(0, 12) : []);

// ---------- in words ----------

/** "reminder at its time", "reminder 15 min before", "no reminder" */
function describeReminderValue(r: string | null): string {
  if (r === null) return 'default reminder';
  if (r === 'off') return 'no reminder';
  const abs = MOMENT.exec(r);
  if (abs) return `reminder ${dayLabel(abs[1]).toLowerCase()} ${abs[2]}`;
  const min = parseInt(r, 10);
  if (!min) return 'reminder at its time';
  const n = Math.abs(min);
  const amount = n % 60 === 0 ? `${n / 60} h` : `${n} min`;
  return `reminder ${amount} ${min < 0 ? 'before' : 'after'}`;
}

/** Repeats, reminders and the rest of task details, for the action list. */
export function describeOptions(f: TaskFields, titleOf: (id: string) => string): string[] {
  const rep = f.repeat ? describeRec(f.repeat) : '';
  return [
    f.repeat === null ? 'stop repeating' : rep ? rep[0].toLowerCase() + rep.slice(1) : null,
    f.reminder !== undefined ? describeReminderValue(f.reminder) : null,
    f.timer !== undefined ? (f.timer ? 'starts a timer by itself' : 'no timer') : null,
    f.must_not_miss !== undefined ? (f.must_not_miss ? 'must not miss' : 'normal alerts') : null,
    f.status === 'doing' ? 'in progress' : f.status === 'todo' ? 'not started' : null,
    f.custom_status === null ? 'clear status' : f.custom_status ? `status “${f.custom_status}”` : null,
    f.snooze_until === null ? 'wake up' : f.snooze_until ? `snooze until ${dayLabel(f.snooze_until.slice(0, 10)).toLowerCase()} ${f.snooze_until.slice(11)}` : null,
    f.category ? f.category : null,
    f.remove_tags?.length ? `remove ${f.remove_tags.map((t) => `#${t}`).join(' ')}` : null,
    f.waits_for ? (f.waits_for.length ? `waits for ${f.waits_for.map(titleOf).join(', ')}` : 'waits for nothing') : null,
    f.in_calendar === true ? 'add to calendar' : f.in_calendar === false ? 'take out of calendar' : null,
    f.remind_at_place === null ? 'no place reminder' : f.remind_at_place ? (f.remind_at_place.toLowerCase() === 'here' ? 'remind me when I’m back here' : `remind me at ${f.remind_at_place}`) : null,
  ].filter((x): x is string => !!x);
}

/** "tomorrow 09:00 in Work" */
export function describeWhen(f: TaskFields): string {
  return [
    f.pipeline_state === 'someday'
      ? 'someday'
      : f.due_date
        ? dayLabel(f.due_date).toLowerCase()
        : f.due_week
          ? (weekLabel(f.due_week)?.text ?? f.due_week)
          : f.due_date === null && f.due_week === null
            ? 'no date'
            : f.due_date === null && f.due_week === undefined
              ? 'no date'
              : f.pipeline_state && f.pipeline_state !== 'inbox'
                ? f.pipeline_state
                : null,
    f.due_time ?? (f.due_part ? PART_LABEL[f.due_part] : null),
    f.project && f.project !== 'Inbox' ? `in ${f.project}` : null,
  ]
    .filter(Boolean)
    .join(' ');
}
