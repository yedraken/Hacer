// S25 habits: definitions in /_config/habits.yaml, one /Journals/YYYY-MM-DD.md per day with a `habits:` map.
import { addDays, ymd } from './dates';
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
}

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
    icon: String(h.icon ?? '●'),
    kind: h.kind === 'count' ? 'count' : 'bool',
    target: Number(h.target ?? 1) || 1,
    unit: String(h.unit ?? ''),
    step: Number(h.step ?? 1) || 1,
    days: String(h.days ?? '0,1,2,3,4,5,6')
      .split(',')
      .map(Number)
      .filter((d) => d >= 0 && d <= 6),
  }));
}

export function serializeHabits(list: Habit[]): string {
  return ['# Hacer habits', ...dumpListOfMaps('habits', list.map((h) => ({ id: h.id, name: h.name, icon: h.icon, kind: h.kind, target: h.target, unit: h.unit, step: h.step, days: h.days.join(',') })))].join('\n') + '\n';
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

/** Sync merge for one day written on two devices: yes beats no, the larger number wins, notes join. */
export function mergeJournals(a: string, b: string): string {
  const x = parseJournal('/Journals/x.md', a);
  const y = parseJournal('/Journals/x.md', b);
  const habits: Record<string, Scalar> = { ...x.habits };
  for (const [k, v] of Object.entries(y.habits)) {
    const u = habits[k];
    if (typeof v === 'boolean' || typeof u === 'boolean') habits[k] = !!u || !!v;
    else if (typeof v === 'number' || typeof u === 'number') habits[k] = Math.max(Number(u ?? 0), Number(v ?? 0));
    else habits[k] = v ?? u ?? null;
  }
  const note = x.note === y.note ? x.note : [x.note, y.note].filter(Boolean).join('\n\n');
  return serializeJournal({ date: x.date || y.date, habits, note });
}

export function isDone(h: Habit, v: Scalar | undefined): boolean {
  if (h.kind === 'bool') return v === true;
  return typeof v === 'number' && v >= h.target;
}

/** Streak: consecutive scheduled days done, counting back from today (today not yet done doesn't break it). */
export function streak(h: Habit, logs: Map<string, DayLog>, now = new Date()): { current: number; best: number } {
  const days: boolean[] = []; // newest first, scheduled days only
  for (let i = 0; i < 400; i++) {
    const d = addDays(now, -i);
    if (h.days.includes(d.getDay())) days.push(isDone(h, logs.get(ymd(d))?.habits[h.id]));
  }
  let current = 0;
  for (let i = 0; i < days.length; i++) {
    if (days[i]) current++;
    else if (i === 0) continue; // today not done yet doesn't break the streak
    else break;
  }
  let best = 0;
  let run = 0;
  for (const d of days) {
    run = d ? run + 1 : 0;
    best = Math.max(best, run);
  }
  return { current, best };
}

export function missedRun(h: Habit, logs: Map<string, DayLog>, now = new Date()): number {
  let n = 0;
  for (let i = 1; i < 60; i++) {
    const d = addDays(now, -i);
    if (!h.days.includes(d.getDay())) continue;
    if (isDone(h, logs.get(ymd(d))?.habits[h.id])) break;
    n++;
  }
  return n;
}

/** Input for the digest's coaching line: "workout: 5-day streak; meditate: missed 3 days". */
export function habitSummary(habits: Habit[], logs: Map<string, DayLog>, now = new Date()): string {
  return habits
    .map((h) => {
      const s = streak(h, logs, now).current;
      const missed = missedRun(h, logs, now);
      return s ? `${h.name}: ${s}-day streak` : missed ? `${h.name}: missed ${missed} day${missed === 1 ? '' : 's'}` : `${h.name}: just started`;
    })
    .join('; ');
}

export function localNudge(habits: Habit[], logs: Map<string, DayLog>, now = new Date()): string {
  const best = habits.map((h) => ({ h, s: streak(h, logs, now).current })).sort((a, b) => b.s - a.s)[0];
  const missed = habits.map((h) => ({ h, m: missedRun(h, logs, now) })).sort((a, b) => b.m - a.m)[0];
  if (best?.s && missed?.m) return `${best.s} days of ${best.h.name.toLowerCase()} in a row. ${missed.h.name} has slipped for ${missed.m} days; today's a good day to pick it back up.`;
  if (best?.s) return `${best.s} days of ${best.h.name.toLowerCase()} in a row. Keep it going.`;
  if (missed?.m) return `${missed.h.name} has slipped for ${missed.m} days. One small go today restarts the streak.`;
  return '';
}

/** 365 days × habits done ratio for the heatmap (0..1 per day). */
export function heatmap(habits: Habit[], logs: Map<string, DayLog>, now = new Date(), only?: string): { date: string; value: number }[] {
  const list = only ? habits.filter((h) => h.id === only) : habits;
  return Array.from({ length: 365 }, (_, i) => {
    const d = addDays(now, i - 364);
    const scheduled = list.filter((h) => h.days.includes(d.getDay()));
    const log = logs.get(ymd(d));
    const done = scheduled.filter((h) => isDone(h, log?.habits[h.id])).length;
    return { date: ymd(d), value: scheduled.length ? done / scheduled.length : 0 };
  });
}
