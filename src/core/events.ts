// S26 anticipation engine: /Events/*.md milestones, the horizon bar, and prep tasks spawned at T-minus.
import { addDays, daysBetween, parseYmd, ymd } from './dates';
import { bodyOf } from './frontmatter';
import { EVENTS } from './types';

export interface Milestone {
  path: string;
  id: string; // stable, from the file name
  title: string;
  date: string; // next occurrence (yearly ones roll forward)
  storedDate: string;
  yearly: boolean;
  auto: boolean;
  icon: string;
  template: string | null;
  horizon: number;
}

export const isEventPath = (p: string) => p.toLowerCase().startsWith(`/${EVENTS.toLowerCase()}/`) && p.toLowerCase().endsWith('.md');

const key = (src: string, k: string) => {
  const m = new RegExp(`^${k}:\\s*(.*)$`, 'm').exec(src);
  return m ? m[1].trim().replace(/^["']|["']$/g, '') : null;
};

export function parseMilestone(path: string, content: string, now = new Date()): Milestone | null {
  const fm = /^﻿?---\r?\n([\s\S]*?)\r?\n---/.exec(content)?.[1] ?? '';
  const stored = key(fm, 'event_date');
  if (!stored || !/^\d{4}-\d{2}-\d{2}$/.test(stored)) return null;
  const yearly = (key(fm, 'recurrence') ?? '').startsWith('yearly');
  let date = stored;
  if (yearly) {
    const today = ymd(now);
    const [, m, d] = stored.split('-');
    date = `${now.getFullYear()}-${m}-${d}`;
    if (date < today) date = `${now.getFullYear() + 1}-${m}-${d}`;
  }
  const file = path.split('/').pop()!.replace(/\.md$/i, '');
  const heading = /^#\s+(.+)$/m.exec(bodyOf(content))?.[1];
  return {
    path,
    id: file.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
    title: key(fm, 'title') ?? heading ?? file.replace(/_/g, ' '),
    date,
    storedDate: stored,
    yearly,
    auto: key(fm, 'auto_trigger_tasks') !== 'false',
    icon: key(fm, 'icon') ?? '📅',
    template: key(fm, 'template') ?? guessTemplate(file),
    horizon: Number(key(fm, 'horizon_days') ?? 60) || 60,
  };
}

export function milestoneContent(o: { title: string; date: string; yearly: boolean; icon: string; template: string | null }): string {
  return [
    '---',
    'type: "milestone"',
    `title: ${JSON.stringify(o.title)}`,
    `event_date: "${o.date}"`,
    `recurrence: "${o.yearly ? 'yearly' : 'none'}"`,
    'auto_trigger_tasks: true',
    `icon: ${JSON.stringify(o.icon)}`,
    ...(o.template ? [`template: ${JSON.stringify(o.template)}`] : []),
    '---',
    '',
  ].join('\n');
}

export function guessTemplate(text: string): string | null {
  const t = text.toLowerCase();
  if (/birthday|b-?day|bday/.test(t)) return 'Birthday';
  if (/wedding|anniversary/.test(t)) return 'Wedding';
  if (/trip|holiday|vacation|flight|travel/.test(t)) return 'Trip';
  if (/launch|release|go[- ]live|deadline/.test(t)) return 'Launch';
  return null;
}

export function guessIcon(text: string): string {
  const t = text.toLowerCase();
  if (/birthday|bday/.test(t)) return '🎂';
  if (/wedding|anniversary/.test(t)) return '💍';
  if (/trip|holiday|vacation|flight|travel/.test(t)) return '✈️';
  if (/launch|release/.test(t)) return '🚀';
  return '📅';
}

/** Built-in prep templates; files in /Templates/Events/<Name>.md override them. */
export const EVENT_TEMPLATES: Record<string, string> = {
  Birthday: '- [ ] Buy a gift for {{title}} @-7d !4\n- [ ] Pick up a card @-2d !4\n- [ ] Send a message @0d !3',
  Wedding: '- [ ] RSVP @-42d !3\n- [ ] Buy a gift @-14d !3\n- [ ] Sort out what to wear @-7d !3\n- [ ] Book travel @-21d !3',
  Trip: '- [ ] Check passport and documents @-30d !4\n- [ ] Book transport to the airport @-14d !3\n- [ ] Pack @-2d !4\n- [ ] Check in online @-1d !5',
  Launch: '- [ ] Final review @-7d !4\n- [ ] Announcement drafted @-3d !4\n- [ ] Go / no-go check @-1d !5',
};

export interface PrepStep {
  index: number;
  text: string;
  offset: number; // days relative to the event (negative = before)
  urgency: number;
}

export function parsePrep(src: string, title: string): PrepStep[] {
  const out: PrepStep[] = [];
  let i = 0;
  for (const line of src.split('\n')) {
    const m = /^\s*[-*] \[ \] (.+?)\s+@([+-]?\d+)d(?:\s+!([1-5]))?\s*$/.exec(line);
    if (!m) continue;
    out.push({ index: i++, text: m[1].replace(/\{\{title\}\}/g, title), offset: +m[2], urgency: m[3] ? +m[3] : 3 });
  }
  return out;
}

export interface Spawn {
  id: string;
  title: string;
  due: string;
  urgency: number;
  milestone: string;
}

/** Prep tasks whose T-minus day has come (and the event hasn't passed); stable ids stop duplicates. */
export function dueSpawns(m: Milestone, steps: PrepStep[], now = new Date()): Spawn[] {
  if (!m.auto) return [];
  const today = ymd(now);
  if (m.date < today) return [];
  const year = m.date.slice(0, 4);
  return steps
    .map((s) => ({ s, day: ymd(addDays(parseYmd(m.date), s.offset)) }))
    .filter(({ day }) => day <= today)
    .map(({ s }) => ({ id: `ev-${m.id}-${year}-${s.index}`, title: s.text, due: today, urgency: s.urgency, milestone: m.title }));
}

/** Upcoming prep steps for the milestone page ("Buy a gift · appears Mon 8 Feb"). */
export function upcomingSteps(m: Milestone, steps: PrepStep[]): { text: string; day: string }[] {
  return steps.map((s) => ({ text: s.text, day: ymd(addDays(parseYmd(m.date), s.offset)) })).sort((a, b) => (a.day < b.day ? -1 : 1));
}

export type Intensity = 'far' | 'near' | 'now';
export function horizon(list: Milestone[], now = new Date(), max = 5): { m: Milestone; days: number; label: string; intensity: Intensity }[] {
  return list
    .map((m) => ({ m, days: daysBetween(now, parseYmd(m.date)) }))
    .filter(({ m, days }) => days >= 0 && days <= m.horizon)
    .sort((a, b) => a.days - b.days)
    .slice(0, max)
    .map(({ m, days }) => ({
      m,
      days,
      label: days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days < 14 ? `${days} days` : `${Math.round(days / 7)} weeks`,
      intensity: days <= 2 ? 'now' : days <= 14 ? 'near' : 'far',
    }));
}

/** "Mom's 60th birthday 15 Feb": a milestone-like capture more than two weeks away. */
export function looksLikeMilestone(title: string, due: string | null, now = new Date()): boolean {
  if (!due || !guessTemplate(title)) return false;
  return daysBetween(now, parseYmd(due)) >= 14;
}
