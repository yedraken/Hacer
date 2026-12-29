// Recurring tasks (A12.2) and repeat detection (A21).
// The `recurrence` key holds: daily | weekdays | weekly | monthly | weekly:mon,thu | every:3d | every:2w | monthly:15
import { addWeeks, isoWeek, weekStart, ymd } from './dates';

export type Rec =
  | { kind: 'daily' }
  | { kind: 'weekdays' }
  | { kind: 'weekly'; days: number[] } // 0 = Sunday; empty = same weekday as the task's date
  | { kind: 'monthly'; day: number | null } // null = same day of month as the task's date
  | { kind: 'every'; n: number; unit: 'd' | 'w' }
  | { kind: 'everyMonths'; n: number }
  | { kind: 'after'; n: number; unit: 'd' | 'w' | 'mo' } // relative to completion date
  | { kind: 'nth'; picks: { n: number; day: number }[] } // n = 1..5, or -1 for last
  | { kind: 'firstWeekday' }
  | { kind: 'yearly'; month: number; day: number };

const DAY_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function parseRec(s: string | null | undefined): Rec | null {
  if (!s) return null;
  const v = s.trim().toLowerCase();
  if (v === 'daily') return { kind: 'daily' };
  if (v === 'weekdays') return { kind: 'weekdays' };
  if (v === 'weekly') return { kind: 'weekly', days: [] };
  if (v === 'monthly') return { kind: 'monthly', day: null };
  let m = /^weekly:([a-z,]+)$/.exec(v);
  if (m) {
    const days = [...new Set(m[1].split(',').map((d) => DAY_KEYS.indexOf(d.slice(0, 3))).filter((d) => d >= 0))].sort();
    return days.length ? { kind: 'weekly', days } : null;
  }
  m = /^monthly:(\d{1,2})$/.exec(v);
  if (m && +m[1] >= 1 && +m[1] <= 31) return { kind: 'monthly', day: +m[1] };
  m = /^yearly:(\d{2})-(\d{2})$/.exec(v);
  if (m) return { kind: 'yearly', month: +m[1] - 1, day: +m[2] };
  if (v === 'yearly') return { kind: 'yearly', month: -1, day: -1 };
  if (v === 'monthly:1wd') return { kind: 'firstWeekday' };
  m = /^monthly:((?:-?\d[a-z]{3},?)+)$/.exec(v);
  if (m) {
    const picks = m[1].split(',').filter(Boolean).map((p) => ({ n: parseInt(p, 10), day: DAY_KEYS.indexOf(p.replace(/^-?\d/, '')) }));
    if (picks.every((p) => p.day >= 0 && p.n !== 0 && p.n >= -1 && p.n <= 5)) return { kind: 'nth', picks };
  }
  m = /^after:(\d{1,2})(?:mo|m)$/.exec(v);
  if (m && +m[1] >= 1) return { kind: 'after', n: +m[1], unit: 'mo' };
  m = /^after:(\d{1,3})([dw])$/.exec(v);
  if (m && +m[1] >= 1) return { kind: 'after', n: +m[1], unit: m[2] as 'd' | 'w' };
  m = /^every:(\d{1,2})mo$/.exec(v);
  if (m && +m[1] >= 1) return { kind: 'everyMonths', n: +m[1] };
  m = /^every:(\d{1,3})([dw])$/.exec(v);
  if (m && +m[1] >= 1) return { kind: 'every', n: +m[1], unit: m[2] as 'd' | 'w' };
  return null;
}

export function formatRec(r: Rec): string {
  switch (r.kind) {
    case 'daily':
      return 'daily';
    case 'weekdays':
      return 'weekdays';
    case 'weekly':
      return r.days.length ? `weekly:${r.days.map((d) => DAY_KEYS[d]).join(',')}` : 'weekly';
    case 'monthly':
      return r.day ? `monthly:${r.day}` : 'monthly';
    case 'every':
      return `every:${r.n}${r.unit}`;
    case 'everyMonths':
      return `every:${r.n}mo`;
    case 'after':
      return `after:${r.n}${r.unit}`;
    case 'nth':
      return `monthly:${r.picks.map((p) => `${p.n}${DAY_KEYS[p.day]}`).join(',')}`;
    case 'firstWeekday':
      return 'monthly:1wd';
    case 'yearly':
      return r.month < 0 ? 'yearly' : `yearly:${String(r.month + 1).padStart(2, '0')}-${String(r.day).padStart(2, '0')}`;
  }
}

const ord = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;

/** "Repeats weekly on Mon, Thu" */
export function describeRec(s: string | null | undefined): string {
  const r = parseRec(s);
  if (!r) return '';
  switch (r.kind) {
    case 'daily':
      return 'Repeats daily';
    case 'weekdays':
      return 'Repeats weekdays';
    case 'weekly':
      return r.days.length ? `Repeats weekly on ${r.days.map((d) => DAY_NAMES[d]).join(', ')}` : 'Repeats weekly';
    case 'monthly':
      return r.day ? `Repeats monthly on the ${ord(r.day)}` : 'Repeats monthly';
    case 'every':
      return r.n === 1 ? `Repeats every ${r.unit === 'd' ? 'day' : 'week'}` : `Repeats every ${r.n} ${r.unit === 'd' ? 'days' : 'weeks'}`;
    case 'everyMonths':
      return r.n === 1 ? 'Repeats monthly' : `Repeats every ${r.n} months`;
    case 'after': {
      const unit = r.unit === 'd' ? (r.n === 1 ? 'day' : 'days') : r.unit === 'w' ? (r.n === 1 ? 'week' : 'weeks') : r.n === 1 ? 'month' : 'months';
      return `Repeats ${r.n} ${unit} after done`;
    }
    case 'nth':
      return `Repeats on the ${r.picks.map((p) => `${p.n === -1 ? 'last' : ord(p.n)} ${DAY_NAMES[p.day]}`).join(' and ')} of the month`;
    case 'firstWeekday':
      return 'Repeats on the first weekday of the month';
    case 'yearly':
      return r.month < 0 ? 'Repeats yearly' : `Repeats yearly on ${r.day} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][r.month]}`;
  }
}

export function isRelativeRec(rec: string | null | undefined): boolean {
  return parseRec(rec)?.kind === 'after';
}

const day0 = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const parseYmd = (s: string) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
};
function monthDay(y: number, m: number, day: number): Date {
  const last = new Date(y, m + 1, 0).getDate();
  return new Date(y, m, Math.min(day, last));
}

function nthOfMonth(d: Date): { n: number; last: boolean } {
  const n = Math.floor((d.getDate() - 1) / 7) + 1;
  const last = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7).getMonth() !== d.getMonth();
  return { n, last };
}

function matches(r: Rec, d: Date, anchor: Date): boolean {
  switch (r.kind) {
    case 'everyMonths': {
      const months = (d.getFullYear() - anchor.getFullYear()) * 12 + d.getMonth() - anchor.getMonth();
      return months >= 0 && months % r.n === 0 && monthDay(d.getFullYear(), d.getMonth(), anchor.getDate()).getDate() === d.getDate();
    }
    case 'after':
      return true;
    case 'nth': {
      const { n, last } = nthOfMonth(d);
      return r.picks.some((p) => p.day === d.getDay() && (p.n === n || (p.n === -1 && last)));
    }
    case 'firstWeekday': {
      if (d.getDay() === 0 || d.getDay() === 6) return false;
      for (let i = 1; i < d.getDate(); i++) {
        const x = new Date(d.getFullYear(), d.getMonth(), i).getDay();
        if (x !== 0 && x !== 6) return false;
      }
      return true;
    }
    case 'yearly': {
      const month = r.month < 0 ? anchor.getMonth() : r.month;
      const day = r.month < 0 ? anchor.getDate() : r.day;
      return d.getMonth() === month && monthDay(d.getFullYear(), month, day).getDate() === d.getDate();
    }
    case 'daily':
      return true;
    case 'weekdays':
      return d.getDay() >= 1 && d.getDay() <= 5;
    case 'weekly':
      return r.days.length ? r.days.includes(d.getDay()) : d.getDay() === anchor.getDay();
    case 'monthly': {
      const want = monthDay(d.getFullYear(), d.getMonth(), r.day ?? anchor.getDate());
      return want.getDate() === d.getDate();
    }
    case 'every': {
      const step = r.unit === 'd' ? r.n : r.n * 7;
      const diff = Math.round((day0(d).getTime() - day0(anchor).getTime()) / 86_400_000);
      return diff >= 0 && diff % step === 0;
    }
  }
}

/** First date on or after `from` that fits the rule. */
export function firstOn(rec: string, from: Date, anchorYmd?: string | null): string | null {
  const r = parseRec(rec);
  if (!r) return null;
  if (r.kind === 'after') return ymd(day0(from));
  const anchor = anchorYmd ? parseYmd(anchorYmd) : day0(from);
  // A valid interval can be as long as 999 weeks or 99 months.
  const horizon = r.kind === 'every' ? r.n * (r.unit === 'w' ? 7 : 1) : r.kind === 'everyMonths' ? 31 * r.n : 400;
  for (let i = 0; i < horizon; i++) {
    const d = addDays(from, i);
    if (matches(r, d, anchor)) return ymd(d);
  }
  return null;
}

/**
 * The day a repeating task starts on: its date if the rule allows that day, else the next day that
 * fits. With no date: the first day from today, or from tomorrow once today's time has passed.
 */
export function repeatStart(rec: string, due: string | null | undefined, time: string | null | undefined, now: Date = new Date()): string | null {
  const r = parseRec(rec);
  if (!r) return due ?? null;
  if (r.kind === 'after') return due ?? ymd(day0(now));
  if (due) return firstOn(rec, parseYmd(due), due) ?? due;
  const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const passed = !!time && time <= hhmm;
  return firstOn(rec, passed ? addDays(now, 1) : day0(now), ymd(now));
}

/**
 * Next occurrence strictly after today (A12.2): a daily task done 3 days late creates one copy
 * for tomorrow, not three overdue ones. The old due date anchors weekly/monthly/every rules;
 * `after:` rules always count from today (the completion date).
 */
export function nextOccurrence(rec: string, prevDue: string | null, today: Date = new Date()): string | null {
  const r = parseRec(rec);
  if (!r) return null;
  if (r.kind === 'after') {
    const today0 = day0(today);
    const compute = (base: Date) =>
      r.unit === 'd'
        ? ymd(addDays(base, r.n))
        : r.unit === 'w'
          ? ymd(addDays(base, r.n * 7))
          : ymd(monthDay(base.getFullYear(), base.getMonth() + r.n, base.getDate()));
    const fromToday = compute(today0);
    if (prevDue && fromToday <= prevDue) return compute(parseYmd(prevDue));
    return fromToday;
  }
  const anchor = prevDue ? parseYmd(prevDue) : day0(today);
  // Finishing early consumes the scheduled occurrence, too. Otherwise the
  // next ID can equal this task's own ID and the series silently stops.
  const start = addDays(anchor > today ? anchor : today, 1);
  return firstOn(rec, start, ymd(anchor));
}

/** True if this repeat rule makes sense as a flexible week-only repeat (no fixed weekday). */
export function isWeekBasedRec(rec: string | null | undefined): boolean {
  const r = parseRec(rec);
  if (!r) return false;
  return (r.kind === 'weekly' && r.days.length === 0) || (r.kind === 'every' && r.unit === 'w') || (r.kind === 'after' && r.unit === 'w');
}

/**
 * Next flexible ISO week for a repeating task that has `due_week` instead of `due_date`.
 * Always returns a week strictly after the current week (so finishing last week's shop today
 * schedules next week, not an already-past week).
 */
export function nextWeekOccurrence(rec: string, prevWeek: string | null | undefined, today: Date = new Date()): string | null {
  const r = parseRec(rec);
  if (!r) return null;
  const cur = isoWeek(today);
  if (r.kind === 'after') {
    const base = prevWeek && prevWeek > cur ? prevWeek : cur;
    if (r.unit === 'w') return addWeeks(base, r.n);
    if (r.unit === 'mo') {
      const start = weekStart(base) ?? day0(today);
      const next = monthDay(start.getFullYear(), start.getMonth() + r.n, start.getDate());
      const w = isoWeek(next);
      return w > base ? w : addWeeks(base, 1);
    }
    return null;
  }
  const base = prevWeek && prevWeek >= cur ? prevWeek : cur;
  if (r.kind === 'weekly' && r.days.length === 0) return addWeeks(base, 1);
  if (r.kind === 'every' && r.unit === 'w') return addWeeks(base, r.n);
  if (r.kind === 'monthly' || r.kind === 'everyMonths') {
    const mon = weekStart(base) ?? day0(today);
    const months = r.kind === 'everyMonths' ? r.n : 1;
    const next = new Date(mon.getFullYear(), mon.getMonth() + months, mon.getDate());
    const w = isoWeek(next);
    return w > cur ? w : addWeeks(cur, 1);
  }
  return null;
}

/** Predictable id for the next copy, so two offline devices create the same one. */
export function seriesId(id: string): string {
  return id.replace(/-(?:\d{8}|\d{4}W\d{2})$/, '');
}
export function instanceId(id: string, dueOrWeek: string): string {
  return `${seriesId(id)}-${dueOrWeek.replace(/-/g, '')}`;
}

/** iCalendar RRULE for repeating calendar events. */
export function rrule(rec: string, anchorYmd: string): string | null {
  const r = parseRec(rec);
  if (!r || r.kind === 'after') return null;
  const by = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
  const a = parseYmd(anchorYmd);
  switch (r.kind) {
    case 'daily':
      return 'FREQ=DAILY';
    case 'weekdays':
      return 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';
    case 'weekly':
      return `FREQ=WEEKLY;BYDAY=${(r.days.length ? r.days : [a.getDay()]).map((d) => by[d]).join(',')}`;
    case 'monthly':
      return `FREQ=MONTHLY;BYMONTHDAY=${r.day ?? a.getDate()}`;
    case 'every':
      return `FREQ=${r.unit === 'd' ? 'DAILY' : 'WEEKLY'};INTERVAL=${r.n}`;
    case 'everyMonths':
      return `FREQ=MONTHLY;INTERVAL=${r.n}`;
    case 'nth':
      return `FREQ=MONTHLY;BYDAY=${r.picks.map((p) => `${p.n}${by[p.day]}`).join(',')}`;
    case 'firstWeekday':
      return 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=1';
    case 'yearly':
      return 'FREQ=YEARLY';
  }
}

// ---------- A21 layer 2: tasks that usually repeat ----------

export const HABITS: [RegExp, string][] = [
  [/\b(rent|mortgage|bills|council tax|budget review|monthly report)\b/i, 'monthly'],
  [/\b(bins?|rubbish|recycling|timesheets?|groceries|grocery shop|weekly review|meal prep|laundry|change (the )?(bed)?sheets|hoover|vacuum|mow)\b/i, 'weekly'],
  [/\b(meds|medication|tablets|vitamins|water (the )?plants|journal|stretch|walk the dog|feed the (cat|dog)|duolingo)\b/i, 'daily'],
  [/\b(standup|stand-up)\b/i, 'weekdays'],
  // A title that starts with its rhythm ("Daily: write 500 words") isn't read as a repeat by quick add,
  // since it's often a name ("Daily standup notes"); offer it instead.
  [/^\s*(daily|every ?day)\b/i, 'daily'],
  [/^\s*weekly\b/i, 'weekly'],
  [/^\s*fortnightly\b/i, 'every:2w'],
  [/^\s*monthly\b/i, 'monthly'],
];

/** Likely rhythm of a task from its words; null if nothing suggests it repeats. `learned` maps a title key to the user's answer. */
export function suggestRec(title: string, learned: Record<string, string | null> = {}): string | null {
  const key = titleKey(title);
  if (key in learned) return learned[key];
  for (const [re, rec] of HABITS) if (re.test(title)) return rec;
  return null;
}

/** Title with dates, numbers and punctuation removed, lower-cased: groups copies of the same chore. */
export function titleKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/\(\d{4}-\d{2}-\d{2}\)/g, ' ')
    .replace(/\d+/g, ' ')
    .replace(/[^\p{L}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * A21 layer 3: given completion times of tasks with the same title, a rule if the gaps are regular:
 * within ±20% of 1, 7, 14 or ~30 days. Needs at least 3 completions.
 */
export function patternFromHistory(times: Date[]): string | null {
  if (times.length < 3) return null;
  const days = [...times].map(day0).sort((a, b) => a.getTime() - b.getTime());
  const gaps: number[] = [];
  for (let i = 1; i < days.length; i++) gaps.push((days[i].getTime() - days[i - 1].getTime()) / 86_400_000);
  const recent = gaps.slice(-4);
  const fits = (target: number) => recent.every((g) => Math.abs(g - target) <= Math.max(0.5, target * 0.2));
  const last = days[days.length - 1];
  if (fits(1)) return 'daily';
  if (fits(7)) return `weekly:${DAY_KEYS[last.getDay()]}`;
  if (fits(14)) return 'every:2w';
  if (fits(30)) return `monthly:${last.getDate()}`;
  return null;
}
