// S25 habits: definitions in /_config/habits.yaml, one /Journals/YYYY-MM-DD.md per day with a `habits:` map.
import { addDays, at, parseYmd, ymd } from './dates';
import { asDayPart, partAt } from './dayparts';
import type { ReminderItem } from './reminders';
import { blockOf, dumpListOfMaps, dumpMap, parseListOfMaps, parseMapBlock, type Scalar } from './yamlBlocks';
import { JOURNALS } from './types';

export interface Habit {
  id: string; // key in the journal map, e.g. "drink_water_oz"
  name: string;
  icon: string;
  kind: 'bool' | 'count';
  target: number; // count habits; 1 for yes/no
  unit: string;
  step: number; // one tap adds this much
  days: number[]; // 0 = Sunday
  /** This many times a week, on any days (0 = on the days above). */
  perWeek: number;
  /** What it comes after: "After I brush my teeth". A cue you already have beats remembering. */
  cue: string;
  /** The version for a bad day: "one page". Doing it keeps the habit going. */
  small: string;
  why: string;
  /** "HH:MM" or a part of the day; null = no reminder. */
  remind: string | null;
  started: string | null;
  /** Pauses, "from/to,from/to"; an open one ("2026-12-20/") is on now. */
  breaks: string;
  /** What it asked for before you changed it, "until=target|perWeek|days;…", so a new goal never undoes old days. */
  was: string;
}

/** Values in the day's log besides true and amounts. */
export const SMALL = 'small';
export const REST = 'rest';

export const newHabit = (o: Partial<Habit> = {}): Habit => ({ id: '', name: '', icon: '', kind: 'bool', target: 1, unit: '', step: 1, days: [0, 1, 2, 3, 4, 5, 6], perWeek: 0, cue: '', small: '', why: '', remind: null, started: null, breaks: '', was: '', ...o });

export const onBreak = (h: Pick<Habit, 'breaks'>, date: string): boolean =>
  !!h.breaks &&
  h.breaks.split(',').some((b) => {
    const [from, to] = b.split('/');
    return date >= from && (!to || date <= to);
  });
export const isPaused = (h: Pick<Habit, 'breaks'>, now = new Date()): boolean => onBreak(h, ymd(now));
/** The day a pause ends and it starts again; null = when you say so. */
export function pausedUntil(h: Pick<Habit, 'breaks'>, now = new Date()): string | null {
  const to = isPaused(h, now) ? h.breaks.split(',').pop()!.split('/')[1] : '';
  return to ? ymd(addDays(parseYmd(to), 1)) : null;
}
/** Pause from today, until a day (it starts again then) or until you carry on. */
export function pauseHabit(h: Habit, until: string | null, now = new Date()): Habit {
  const before = isPaused(h, now) ? resumeHabit(h, now) : h;
  return { ...before, breaks: [before.breaks, `${ymd(now)}/${until ? ymd(addDays(parseYmd(until), -1)) : ''}`].filter(Boolean).join(',') };
}
/** Carry on (the days in between never count against you). */
export function resumeHabit(h: Habit, now = new Date()): Habit {
  if (!isPaused(h, now)) return h;
  const from = h.breaks.split(',').pop()!.slice(0, 10);
  const rest = h.breaks.split(',').slice(0, -1);
  // Paused and carried on the same day: nothing happened.
  return { ...h, breaks: [...rest, ...(from < ymd(now) ? [`${from}/${ymd(addDays(now, -1))}`] : [])].join(',') };
}
export const togglePause = (h: Habit, now = new Date()): Habit => (isPaused(h, now) ? resumeHabit(h, now) : pauseHabit(h, null, now));

export const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** "Every day", "3 times a week", "Mon, Wed" */
export const howOften = (h: Pick<Habit, 'perWeek' | 'days'>): string => (h.perWeek ? `${h.perWeek} time${h.perWeek === 1 ? '' : 's'} a week` : h.days.length === 7 ? 'Every day' : h.days.map((d) => DAY_SHORT[d]).join(', '));
export const fromMonday = (days: number[]): number[] => [...days].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));

/** The habit as it was on a day in the past. */
export function asOf(h: Habit, date: string): Habit {
  if (!h.was) return h;
  for (const w of h.was.split(';')) {
    const [until, rule = ''] = w.split('=');
    if (date > until) continue;
    const [target, perWeek, days] = rule.split('|');
    return { ...h, target: Number(target) || h.target, perWeek: Number(perWeek) || 0, days: days ? [...days].map(Number) : h.days };
  }
  return h;
}
/** Saving a habit with a new goal: remember the old one for the days up to yesterday. */
export function rememberGoal(old: Habit | undefined, next: Habit, now = new Date()): Habit {
  const rule = (h: Habit) => [h.target, h.perWeek, [...h.days].sort().join('')].join('|');
  if (!old || rule(old) === rule(next)) return next;
  const until = ymd(addDays(now, -1));
  // Changed twice in a day, or it only began today: there's nothing in between to remember.
  if (old.was.split(';').pop()!.startsWith(until) || (old.started && old.started > until)) return { ...next, was: old.was };
  return { ...next, was: [old.was, `${until}=${rule(old)}`].filter(Boolean).join(';') };
}

/** What people see as single characters: a family, a skin tone or a flag is one, however many codes it takes. */
const graphemes = (s: string): string[] => (typeof Intl !== 'undefined' && 'Segmenter' in Intl ? [...new Intl.Segmenter().segment(s)].map((x) => x.segment) : [s]);

/** The icon box holds one character. Typing or picking another replaces it, whichever side it lands on. */
export function iconFrom(typed: string, old = ''): string {
  const all = graphemes(typed.trim()).filter((g) => g.trim());
  return (all.length > 1 ? all.filter((g) => g !== old).pop() : undefined) ?? all[0] ?? '';
}
/** No icon, or one this device can't draw: the first letter of its name. */
export const habitLetter = (h: Pick<Habit, 'name'>): string => (graphemes(h.name.trim())[0] ?? '').toUpperCase();
/** "📖 Read", or just "Read" when it has no icon. */
export const habitTitle = (h: Pick<Habit, 'name' | 'icon'>): string => [h.icon, h.name].filter(Boolean).join(' ');

export const HABITS_PATH = '/_config/habits.yaml';
export const journalPath = (date: string) => `/${JOURNALS}/${date}.md`;
export const isJournalPath = (p: string) => /^\/journals\/\d{4}-\d{2}-\d{2}\.md$/i.test(p);

export const habitId = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40) || 'habit';

export function parseHabits(src: string): Habit[] {
  return parseListOfMaps(blockOf(src, 'habits')).map((h) => ({
    id: String(h.id ?? habitId(String(h.name ?? 'habit'))),
    name: String(h.name ?? h.id ?? 'Habit'),
    icon: iconFrom(String(h.icon ?? '')),
    kind: h.kind === 'count' ? 'count' : 'bool',
    target: Number(h.target ?? 1) || 1,
    unit: String(h.unit ?? ''),
    step: Number(h.step ?? 1) || 1,
    days: String(h.days ?? '0,1,2,3,4,5,6')
      .split(',')
      .map(Number)
      .filter((d) => d >= 0 && d <= 6),
    perWeek: Math.min(7, Math.max(0, Math.round(Number(h.per_week ?? 0)) || 0)),
    cue: String(h.cue ?? ''),
    small: String(h.small ?? ''),
    why: String(h.why ?? ''),
    remind: h.remind ? String(h.remind) : null,
    started: /^\d{4}-\d{2}-\d{2}$/.test(String(h.started ?? '')) ? String(h.started) : null,
    breaks: String(h.breaks ?? ''),
    was: String(h.was ?? ''),
  }));
}

export function serializeHabits(list: Habit[]): string {
  return ['# Hacer habits', ...dumpListOfMaps('habits', list.map((h) => ({ id: h.id, name: h.name, icon: h.icon, kind: h.kind, target: h.target, unit: h.unit, step: h.step, days: h.days.join(','), ...(h.perWeek ? { per_week: h.perWeek } : {}), ...(h.cue ? { cue: h.cue } : {}), ...(h.small ? { small: h.small } : {}), ...(h.why ? { why: h.why } : {}), ...(h.remind ? { remind: h.remind } : {}), ...(h.started ? { started: h.started } : {}), ...(h.breaks ? { breaks: h.breaks } : {}), ...(h.was ? { was: h.was } : {}) })))].join('\n') + '\n';
}

export interface DayLog {
  date: string;
  habits: Record<string, Scalar>;
  note: string;
}

export function parseJournal(path: string, content: string): DayLog {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(content);
  const date = /(\d{4}-\d{2}-\d{2})/.exec(path)?.[1] ?? '';
  return { date, habits: m ? parseMapBlock(blockOf(m[1], 'habits')) : {}, note: (m ? m[2] : content).trim() };
}

export function serializeJournal(log: DayLog): string {
  return ['---', `date: "${log.date}"`, 'type: "daily_log"', ...dumpMap('habits', log.habits), '---', log.note].join('\n').trimEnd() + '\n';
}

/** Sync merge for one day written on two devices: done beats the small version beats no, the larger number wins, notes join. */
export function mergeJournals(a: string, b: string): string {
  const x = parseJournal('/Journals/x.md', a);
  const y = parseJournal('/Journals/x.md', b);
  const habits: Record<string, Scalar> = { ...x.habits };
  for (const [k, v] of Object.entries(y.habits)) {
    const u = habits[k];
    if (v === true || u === true) habits[k] = true;
    else if (v === SMALL || u === SMALL) habits[k] = typeof u === 'number' ? u : typeof v === 'number' ? v : SMALL;
    else if (typeof v === 'boolean' && typeof u === 'boolean') habits[k] = false;
    else if (typeof v === 'number' || typeof u === 'number') habits[k] = Math.max(Number(u ?? 0), Number(v ?? 0));
    else habits[k] = v ?? u ?? null;
  }
  const note = x.note === y.note ? x.note : [x.note, y.note].filter(Boolean).join('\n\n');
  return serializeJournal({ date: x.date || y.date, habits, note });
}

/** Done for the day. The small version counts: turning up is the habit. */
export function isDone(h: Habit, v: Scalar | undefined): boolean {
  // Yes/no and amounts can be swapped later: what was logged the other way still counts.
  if (v === SMALL || v === true) return true;
  return typeof v === 'number' && v >= (h.kind === 'bool' ? 1 : h.target);
}

/** Turned up at all: done, the small version, or part of an amount. */
export const showedUp = (h: Habit, v: Scalar | undefined): boolean => isDone(h, v) || (typeof v === 'number' && v > 0);

export type DayState = 'done' | 'small' | 'rest' | 'missed' | 'off';
/** What happened on a day: rest = you skipped it on purpose or the habit was paused; off = not a day for it. */
export function dayState(h: Habit, date: string, v: Scalar | undefined): DayState {
  if (v === SMALL) return 'small';
  const then = asOf(h, date);
  if (isDone(h, v) || isDone(then, v)) return 'done';
  if (showedUp(h, v)) return 'small';
  if (v === REST || onBreak(h, date)) return 'rest';
  // Any day will do for "3 times a week", so no single day is missed.
  if (h.perWeek || then.perWeek) return 'off';
  const day = parseYmd(date).getDay();
  return h.days.includes(day) && then.days.includes(day) ? 'missed' : 'off';
}

/** Before it was set up, days don't count. Older habits have no start date: their first log is it. */
export function startOf(h: Habit, logs: Map<string, DayLog>): string | null {
  let first = h.started;
  for (const [d, l] of logs) if (l.habits[h.id] !== undefined && showedUp(h, l.habits[h.id]) && (!first || d < first)) first = d;
  return first;
}

/** Every day since it began (at most `max`), newest first. */
function daysBack(h: Habit, logs: Map<string, DayLog>, now: Date, max = 400): { date: string; state: DayState }[] {
  const from = startOf(h, logs);
  const out: { date: string; state: DayState }[] = [];
  for (let i = 0; i < max; i++) {
    const date = ymd(addDays(now, -i));
    if (from && date < from) break;
    out.push({ date, state: dayState(h, date, logs.get(date)?.habits[h.id]) });
  }
  return out;
}

const mondayOf = (d: Date) => ymd(addDays(d, -((d.getDay() + 6) % 7)));

/** "3 times a week" habits: how many days so far in the week of `now`. */
export function weekCount(h: Habit, logs: Map<string, DayLog>, now = new Date()): number {
  const monday = parseYmd(mondayOf(now));
  return Array.from({ length: 7 }, (_, i) => logs.get(ymd(addDays(monday, i)))?.habits[h.id]).filter((v) => showedUp(h, v)).length;
}

/** The weekly goal in the week of `d`: raising it later doesn't undo the weeks before. */
const weekGoal = (h: Habit, d: Date) => Math.min(h.perWeek, asOf(h, mondayOf(d)).perWeek || h.perWeek);

/** Nothing more to do for it today: done, rested, or this week's goal is met. */
export function settledToday(h: Habit, logs: Map<string, DayLog>, now = new Date()): boolean {
  const v = logs.get(ymd(now))?.habits[h.id];
  return isDone(h, v) || v === REST || (h.perWeek > 0 && weekCount(h, logs, now) >= h.perWeek);
}

/** One of today's habits: scheduled, not paused. */
export const isForToday = (h: Habit, now = new Date()): boolean => !onBreak(h, ymd(now)) && h.days.includes(now.getDay());

/**
 * Streak: scheduled days in a row, counting back from today (today not done yet doesn't break it). Rest
 * days and pauses are skipped over. Forgiving: the small version counts, and one missed day is let go; two
 * in a row end it. Habits done some days a week count weeks instead.
 */
export function streak(h: Habit, logs: Map<string, DayLog>, now = new Date(), forgiving = false): { current: number; best: number; unit: 'day' | 'week' } {
  if (h.perWeek > 0) {
    const from = startOf(h, logs);
    const weeks: boolean[] = [];
    for (let i = 0; i < 60; i++) {
      const d = addDays(now, -7 * i);
      if (from && ymd(addDays(parseYmd(mondayOf(d)), 6)) < from) break;
      const hit = weekCount(h, logs, d) >= weekGoal(h, d);
      if (!hit && onBreak(h, mondayOf(d))) continue;
      weeks.push(hit);
    }
    return { ...runs(weeks.map((x) => (x ? 'hit' : 'miss')), false), unit: 'week' };
  }
  const days = daysBack(h, logs, now)
    .filter((d) => d.state !== 'off' && d.state !== 'rest')
    .map((d) => (d.state === 'done' || (d.state === 'small' && (forgiving || logs.get(d.date)?.habits[h.id] === SMALL)) ? ('hit' as const) : ('miss' as const)));
  return { ...runs(days, forgiving), unit: 'day' };
}

/** Newest first. The newest one may still be to come, so a miss there doesn't count. */
function runs(days: ('hit' | 'miss')[], forgiving: boolean): { current: number; best: number } {
  let best = 0;
  let current: number | null = null;
  let run = 0;
  let missed = 0;
  days.forEach((d, i) => {
    if (d === 'hit') {
      run++;
      missed = 0;
      best = Math.max(best, run);
      return;
    }
    if (i === 0) return;
    missed++;
    if (!forgiving || missed >= 2) {
      current ??= run;
      run = 0;
    }
  });
  return { current: current ?? run, best };
}

// ---------- how settled it is ----------

export type HabitStage = 'Starting' | 'Growing' | 'Taking hold' | 'Second nature';

/**
 * How automatic it's likely to be (0 to 1): climbs with every time you do it, about two months to settle,
 * and a missed day only takes a little off. Unlike a streak, it's never back to nothing.
 */
export function strength(h: Habit, logs: Map<string, DayLog>, now = new Date()): number {
  const perDay = 0.5 ** (1 / 13);
  let s = 0;
  if (h.perWeek > 0) {
    const from = startOf(h, logs);
    if (!from) return 0;
    const weeks: number[] = [];
    for (let i = 0; i < 60; i++) {
      const d = addDays(now, -7 * i);
      if (ymd(addDays(parseYmd(mondayOf(d)), 6)) < from) break;
      const part = Math.min(1, weekCount(h, logs, d) / weekGoal(h, d));
      // This week isn't over: only what's done so far counts.
      if ((i > 0 && !onBreak(h, mondayOf(d))) || part > 0) weeks.unshift(i === 0 ? -part : part);
    }
    for (const w of weeks) {
      const m = perDay ** (h.perWeek * (w < 0 ? -w : 1));
      s = s * m + Math.abs(w < 0 ? 1 : w) * (1 - m);
    }
    return s;
  }
  const days = daysBack(h, logs, now).reverse();
  days.forEach((d, i) => {
    if (d.state === 'off' || d.state === 'rest' || (d.state === 'missed' && i === days.length - 1)) return;
    s = s * perDay + (d.state === 'done' ? 1 : d.state === 'small' ? 0.7 : 0) * (1 - perDay);
  });
  return s;
}

export const stageOf = (s: number): HabitStage => (s < 0.25 ? 'Starting' : s < 0.6 ? 'Growing' : s < 0.85 ? 'Taking hold' : 'Second nature');

/** Times you've done it, ever. */
export const timesDone = (h: Habit, logs: Map<string, DayLog>): number => [...logs.values()].filter((l) => showedUp(h, l.habits[h.id])).length;
export const MILESTONES = [7, 21, 50, 100, 200, 365, 500, 1000];

// ---------- help when it's needed ----------

export type HabitAdvice =
  | { kind: 'comeback'; text: string } // missed the last one: don't miss twice
  | { kind: 'smaller'; text: string } // slipping, with no small version yet
  | { kind: 'fewer'; text: string; perWeek: number } // slipping even so
  | { kind: 'dayoff'; text: string; days: number[] } // one weekday never works
  | { kind: 'more'; text: string; target: number } // steady: ready to grow
  | { kind: 'milestone'; text: string };

const WEEKDAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays'];

/** The one most useful thing to say about a habit today, or null. */
export function habitAdvice(h: Habit, logs: Map<string, DayLog>, now = new Date()): HabitAdvice | null {
  if (onBreak(h, ymd(now))) return null;
  const today = ymd(now);
  const times = timesDone(h, logs);
  if (showedUp(h, logs.get(today)?.habits[h.id]) && MILESTONES.includes(times)) return { kind: 'milestone', text: `${times} times now. ${times < 50 ? 'It’s starting to stick.' : 'It’s part of your life now.'}` };
  const past = daysBack(h, logs, now, 60).filter((d) => d.date !== today && (d.state === 'done' || d.state === 'small' || d.state === 'missed'));
  const up = (ds: typeof past) => ds.filter((d) => d.state !== 'missed').length;
  if (h.perWeek === 0) {
    const last = past.slice(0, 14);
    if (last.length >= 10 && up(last) / last.length < 0.4) {
      if (!h.small) return { kind: 'smaller', text: `It’s been hard to fit in lately: ${up(last)} of the last ${last.length}. What’s a version so small you can’t say no?` };
      const per = Math.max(1, Math.min(6, Math.round((up(last) / last.length) * 7) + 1));
      if (h.days.length > per) return { kind: 'fewer', text: `Every time counts, but ${h.days.length} days a week isn’t happening. Try ${per} times a week, any day?`, perWeek: per };
    }
    if (h.days.length > 2 && past.length >= 28 / (7 / h.days.length)) {
      for (const day of h.days) {
        const those = past.filter((d) => parseYmd(d.date).getDay() === day).slice(0, 6);
        const others = past.filter((d) => parseYmd(d.date).getDay() !== day);
        if (those.length >= 4 && up(those) / those.length <= 0.25 && up(others) / others.length >= 0.7) return { kind: 'dayoff', text: `${WEEKDAYS[day]} rarely work out, and the other days do. Take ${WEEKDAYS[day]} off?`, days: h.days.filter((d) => d !== day) };
      }
    }
    // Three weeks at this goal, not at an easier one before it.
    if (h.kind === 'count' && past.length >= 21 && (h.was.split(';').pop() ?? '').slice(0, 10) < past[20].date && past.slice(0, 21).filter((d) => d.state === 'done').length >= 19) {
      const target = h.target + Math.max(h.step, Math.round((h.target * 0.15) / h.step) * h.step);
      return { kind: 'more', text: `Three steady weeks. Ready for ${target}${h.unit ? ` ${h.unit}` : ''}?`, target };
    }
    if (past[0]?.state === 'missed' && past[1] && past[1].state !== 'missed' && isForToday(h, now) && !showedUp(h, logs.get(today)?.habits[h.id]))
      return { kind: 'comeback', text: `Missed one? That barely matters. Just don’t miss twice${h.small ? `: even “${h.small}” counts` : ''}.` };
  }
  return null;
}

// ---------- reminders ----------

/** What a reminder carries instead of a task's path, so "Done" ticks the right day even if it's handled later. */
export const habitRef = (id: string, date: string) => `habit:${id}@${date}`;
export const parseHabitRef = (path: string): { id: string; date: string } | null => {
  const m = /^habit:(.+)@(\d{4}-\d{2}-\d{2})$/.exec(path);
  return m ? { id: m[1], date: m[2] } : null;
};

/** "After breakfast · or just one page" */
export const habitLine = (h: Habit): string => [h.cue, h.small ? `or just: ${h.small}` : ''].filter(Boolean).join(' · ');

export function habitReminders(habits: Habit[], logs: Map<string, DayLog>, now = new Date(), days = 7): ReminderItem[] {
  const out: ReminderItem[] = [];
  for (const h of habits) {
    if (!h.remind) continue;
    for (let i = 0; i < days; i++) {
      const d = addDays(now, i);
      const date = ymd(d);
      if (!isForToday(h, d) || settledToday(h, logs, d)) continue;
      const part = asDayPart(h.remind);
      const when = part ? partAt(date, part) : at(date, h.remind);
      if (Number.isNaN(when.getTime()) || when <= now) continue;
      out.push({ id: `habit-${h.id}`, path: habitRef(h.id, date), title: habitTitle(h), at: when.getTime(), body: habitLine(h) || 'Time for your habit' });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

// ---------- ideas to start from ----------

export const HABIT_IDEAS: Pick<Habit, 'name' | 'icon' | 'small' | 'cue' | 'remind'>[] = [
  { name: 'Drink water', icon: '💧', small: 'one glass', cue: 'When I wake up', remind: 'morning' },
  { name: 'Go for a walk', icon: '🚶', small: 'to the end of the road', cue: 'After lunch', remind: 'afternoon' },
  { name: 'Read', icon: '📖', small: 'one page', cue: 'When I get into bed', remind: 'before_bed' },
  { name: 'Stretch', icon: '🤸', small: 'one stretch', cue: 'After I brush my teeth', remind: 'morning' },
  { name: 'Meditate', icon: '🧘', small: 'three slow breaths', cue: 'After I sit down with my coffee', remind: 'morning' },
  { name: 'Write a journal', icon: '✍️', small: 'one sentence', cue: 'Before I put my phone on charge', remind: 'end_of_day' },
  { name: 'Tidy up', icon: '🧹', small: 'put five things away', cue: 'After dinner', remind: 'tonight' },
  { name: 'Practise a language', icon: '🗣️', small: 'one new word', cue: 'On my way to work', remind: 'morning' },
];

export function missedRun(h: Habit, logs: Map<string, DayLog>, now = new Date()): number {
  const past = daysBack(h, logs, now, 60).filter((d) => d.date !== ymd(now) && d.state !== 'off' && d.state !== 'rest');
  const up = past.findIndex((d) => d.state !== 'missed');
  return up < 0 ? past.length : up;
}

/** Input for the digest's coaching line: "workout: 5-day streak; meditate: missed 3 days". */
export function habitSummary(habits: Habit[], logs: Map<string, DayLog>, now = new Date()): string {
  return habits
    .map((h) => {
      const s = streak(h, logs, now).current;
      const missed = missedRun(h, logs, now);
      return s ? `${h.name}: ${s}-${h.perWeek ? 'week' : 'day'} streak` : missed ? `${h.name}: missed ${missed} day${missed === 1 ? '' : 's'}` : `${h.name}: just started`;
    })
    .join('; ');
}

export function localNudge(habits: Habit[], logs: Map<string, DayLog>, now = new Date()): string {
  const best = habits.map((h) => ({ h, s: h.perWeek ? 0 : streak(h, logs, now).current })).sort((a, b) => b.s - a.s)[0];
  const missed = habits.map((h) => ({ h, m: missedRun(h, logs, now) })).sort((a, b) => b.m - a.m)[0];
  if (best?.s && missed?.m) return `${best.s} days of ${best.h.name.toLowerCase()} in a row. ${missed.h.name} has slipped for ${missed.m} days; today's a good day to pick it back up.`;
  if (best?.s) return `${best.s} days of ${best.h.name.toLowerCase()} in a row. Keep it going.`;
  if (missed?.m) return `${missed.h.name} has slipped for ${missed.m} days. One small go today restarts the streak.`;
  return '';
}

/** 365 days × habits done ratio for the heatmap (0..1 per day). */
export function heatmap(habits: Habit[], logs: Map<string, DayLog>, now = new Date(), only?: string): { date: string; value: number }[] {
  const list = habits.filter((h) => !only || h.id === only).map((h) => ({ h, from: startOf(h, logs) }));
  return Array.from({ length: 365 }, (_, i) => {
    const d = addDays(now, i - 364);
    const date = ymd(d);
    // A habit you start today doesn't dim the days before it.
    const states = list.filter((x) => !x.from || date >= x.from).map((x) => ({ s: dayState(x.h, date, logs.get(date)?.habits[x.h.id]), v: logs.get(date)?.habits[x.h.id] }));
    const asked = states.filter((x) => x.s !== 'off' && x.s !== 'rest');
    return { date, value: asked.length ? asked.filter((x) => x.s === 'done' || x.v === SMALL).length / asked.length : 0 };
  });
}
