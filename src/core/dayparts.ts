// Parts of the day: "before bed", "by the end of the day", "this afternoon". A task can sit on a day without
// an exact time (`due_part` in the file, instead of `due_time`). It has its own place on Today, reminds you
// around then, isn't a calendar appointment and doesn't use up the focus limit.
import { at, ymd } from './dates';
import { createdAt } from './files';
import type { Task } from './types';

/** In the order they come round. */
export const DAY_PARTS = ['morning', 'lunch', 'afternoon', 'end_of_work', 'evening', 'tonight', 'end_of_day', 'before_bed'] as const;
export type DayPart = (typeof DAY_PARTS)[number];

export const PART_LABEL: Record<DayPart, string> = {
  morning: 'morning',
  lunch: 'around lunch',
  afternoon: 'afternoon',
  end_of_work: 'by end of work',
  evening: 'evening',
  tonight: 'at night',
  end_of_day: 'by end of day',
  before_bed: 'before bed',
};

/** Roughly when each part is: used for reminders and order, never shown as an exact time. */
export const DEFAULT_DAY_TIMES: Record<DayPart, string> = {
  morning: '09:00',
  lunch: '12:30',
  afternoon: '14:00',
  end_of_work: '17:00',
  evening: '18:00',
  tonight: '20:00',
  end_of_day: '21:00',
  before_bed: '22:00',
};
let times = DEFAULT_DAY_TIMES;
/** Settings → Today → "Your day". */
export const setDayTimes = (t: Partial<Record<DayPart, string>> | undefined) => void (times = { ...DEFAULT_DAY_TIMES, ...t });
export const partTime = (p: DayPart): string => times[p];

/** A bedtime like 00:30 belongs to the evening before it. */
const afterMidnight = (p: DayPart) => p === 'before_bed' && +times[p].slice(0, 2) < 6;
/** The moment a part of the day comes round on `date`. */
export const partAt = (date: string, p: DayPart): Date => {
  const d = at(date, partTime(p));
  return afterMidnight(p) ? new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, d.getHours(), d.getMinutes()) : d;
};

/** Something to get done by then, rather than something that happens then. */
export const isDeadlinePart = (p: DayPart | null | undefined) => p === 'end_of_work' || p === 'end_of_day' || p === 'before_bed';

export const asDayPart = (v: unknown): DayPart | null => {
  const s = String(v ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  return DAY_PARTS.find((p) => p === s || PART_LABEL[p].replace(/ /g, '_') === s) ?? null;
};

type When = Pick<Task, 'due_date' | 'due_time'> & { due_part?: DayPart | null };

/** "15:00", "before bed", or "". */
export const whenLabel = (t: When): string => t.due_time ?? (t.due_part ? PART_LABEL[t.due_part] : '');
/** The day and time together: "today 15:00", "today before bed", "this evening", "tonight", "Fri evening". */
export function dayAndWhen(day: string, t: When): string {
  const p = t.due_time ? null : t.due_part;
  if (day.toLowerCase() === 'today' && p === 'tonight') return 'tonight';
  if (day.toLowerCase() === 'today' && (p === 'morning' || p === 'afternoon' || p === 'evening')) return `this ${p}`;
  return `${day} ${whenLabel(t)}`.trim();
}
/** For sorting within a day: the time, or roughly when the part is. */
export const clockOf = (t: When): string | null => {
  if (t.due_time || !t.due_part) return t.due_time ?? null;
  const c = partTime(t.due_part);
  return afterMidnight(t.due_part) ? `${24 + +c.slice(0, 2)}${c.slice(2)}` : c; // sorts last
};

/** "Before bed" isn't over at midnight if you're still up. */
export const NIGHT_ENDS = 4;
const nightDay = (now: Date) => ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours() - NIGHT_ENDS, now.getMinutes()));
/** The day you're still in: until 04:00 that's yesterday for "before bed". */
export const dayFor = (p: DayPart | null | undefined, now: Date): string => (p === 'before_bed' ? nightDay(now) : ymd(now));

/** Its day has gone. */
export const isPastDue = (t: When, now = new Date()): boolean => !!t.due_date && t.due_date < dayFor(t.due_time ? null : t.due_part, now);

/** On today, in a part of the day rather than at a time. */
export const isLooseToday = (t: When, now = new Date()): boolean => !!t.due_part && !t.due_time && !!t.due_date && t.due_date <= ymd(now) && !isPastDue(t, now);

/**
 * When a part-of-day task reminds you. Added after that ("before bed", typed at 22:40): an hour after you
 * added it, so it isn't silently missed.
 */
export function partReminderAt(t: When & { id?: string }, minutesBefore: number): Date | null {
  if (!t.due_date || !t.due_part) return null;
  const fire = new Date(partAt(t.due_date, t.due_part).getTime() - minutesBefore * 60_000);
  const made = t.id ? createdAt(t.id) : null;
  if (!made || made < fire || dayFor(t.due_part, made) !== t.due_date) return fire;
  const later = new Date(made.getTime() + 3_600_000);
  const midnight = at(t.due_date, '23:59');
  return t.due_part !== 'before_bed' && later > midnight ? midnight : later;
}
