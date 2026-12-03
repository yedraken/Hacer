// Stage 1.5: the offline classifier (§3.2). Runs when the spec's Stage 1 lists don't match and
// always answers instantly, so every capture becomes a task without AI. AI can refine it later.
import { tokenize } from './normalize';
import { MINUTES, type Category, type Energy, type Minutes, type TriageResult } from './types';

interface Entry {
  re: RegExp;
  category?: Category;
  minutes?: Minutes;
  weight?: number;
  event?: boolean;
}

const W = (words: string) => new RegExp(`\\b(?:${words})\\b`, 'i');

export const OFFLINE_TABLE: Entry[] = [
  // Events
  { re: W('meeting|meet with|appt|appointment|interview|standup|stand-up|1:1|one-to-one|sync with|call with|lunch with|dinner with|coffee with|drinks with|webinar|conference'), category: 'Work', minutes: 30, weight: 2, event: true },
  { re: W('dentist|doctor|doctors|gp|hospital|vet|haircut|barber|optician|physio|checkup|check-up'), category: 'Admin', minutes: 60, weight: 3, event: true },
  { re: W('wedding|birthday|party|funeral|concert|gig|flight|train to'), category: 'Errands', minutes: 120, weight: 2, event: true },
  // Errands
  { re: W('buy|pick up|pickup|collect|drop off|return|post|shop|shopping|groceries|grocery|supermarket|pharmacy|chemist|parcel'), category: 'Errands', minutes: 30, weight: 2 },
  // Learning
  { re: W('read|learn|study|course|practise|practice|revise|revision|tutorial|lecture|homework|duolingo|research'), category: 'Learning', minutes: 60, weight: 2 },
  // Work
  { re: W('report|deck|slides|presentation|review pr|pr review|deploy|release|budget|invoice|proposal|spreadsheet|forecast|roadmap|spec|client|contract|meeting notes|agenda|okr|okrs|kpi|timesheet|payroll'), category: 'Work', minutes: 60, weight: 2 },
  { re: W('draft|write|prepare|plan|design|build|refactor|analyse|analyze'), category: 'Work', minutes: 60, weight: 1 },
  // Home
  { re: W('fix|tidy|cook|garden|hoover|vacuum|iron|ironing|repair|mow|declutter|bins|recycling|bedsheets|fridge|dinner'), category: 'Home', minutes: 30, weight: 2 },
  // Admin
  { re: W('pay|renew|book|cancel|register|insurance|tax|bank|passport|licence|license|form|bill|bills|subscription|council|mortgage|rent|claim|refund'), category: 'Admin', minutes: 15, weight: 2 },
  // Quick verbs: 5 minutes
  { re: W('send|sign|check|confirm|book|pay|renew|text|ring|message|whatsapp|dm|ping|remind|order|rsvp|reply|forward'), minutes: 5, weight: 1 },
];

const SMALL = W('quick|quickly|small|just|tiny|briefly');
const BIG = W('big|full|entire|overhaul|whole|complete|deep');
const DRAFTING = W('draft|write');

function step(m: Minutes, by: number): Minutes {
  const i = MINUTES.indexOf(m);
  return MINUTES[Math.min(MINUTES.length - 1, Math.max(0, i + by))];
}

/** Learned corrections: (first two meaningful words) → your value. Max 500 rows, newest wins. */
export interface Learned {
  [key: string]: { minutes?: Minutes; category?: Category; notEvent?: boolean; energy?: Energy; t: number };
}

const FILLER = new Set(['a', 'an', 'the', 'to', 'my', 'some', 'for', 'and', 'with', 'of', 'on', 'in', 'at', 'up', 'i', 'need', 'must', 'should', 'go', 'get']);
export function learnKey(text: string): string {
  return tokenize(text)
    .filter((w) => !FILLER.has(w) && !/^\d+$/.test(w))
    .slice(0, 2)
    .join(' ');
}

export function learn(table: Learned, text: string, value: Omit<Learned[string], 't'>): Learned {
  const key = learnKey(text);
  if (!key) return table;
  const next: Learned = { ...table, [key]: { ...table[key], ...value, t: Date.now() } };
  const keys = Object.keys(next);
  if (keys.length > 500) keys.sort((a, b) => next[a].t - next[b].t).slice(0, keys.length - 500).forEach((k) => delete next[k]);
  return next;
}

export interface OfflineGuess extends TriageResult {
  energy_level: Energy;
  event: boolean;
}

export function classifyOffline(text: string, learned: Learned = {}): OfflineGuess {
  const score = new Map<Category, number>();
  let minutes: Minutes | null = null;
  let minutesWeight = -1;
  let event = false;
  let quick = false;
  for (const e of OFFLINE_TABLE) {
    if (!e.re.test(text)) continue;
    const w = e.weight ?? 1;
    if (e.category) score.set(e.category, (score.get(e.category) ?? 0) + w);
    if (e.event) event = true;
    if (e.minutes === 5) quick = quick || e.re.test(text.trim().split(/\s+/).slice(0, 1).join(' '));
    else if (e.minutes && w > minutesWeight) {
      minutes = e.minutes;
      minutesWeight = w;
    }
  }
  let category: Category = 'Admin';
  let best = 0;
  for (const [c, v] of score) if (v > best || (v === best && c === 'Admin')) [category, best] = [c, v];
  // A quick verb as the first word sets 5 minutes ("send invoice"); elsewhere it doesn't ("write a reply plan").
  let m: Minutes = quick ? 5 : (minutes ?? 30);
  if (category === 'Work' && DRAFTING.test(text) && m >= 60) m = step(m, 1);
  if (SMALL.test(text)) m = step(m, -1);
  if (BIG.test(text)) m = step(m, 1);

  const tokens = tokenize(text);
  let urgency = 3;
  if (/\b(overdue|deadline today)\b/i.test(text)) urgency = 5;
  else if (tokens.some((t) => ['today', 'tonight', 'asap', 'urgent', 'now'].includes(t))) urgency = 4;
  else if (tokens.some((t) => ['someday', 'maybe', 'eventually'].includes(t))) urgency = 1;

  const l = learned[learnKey(text)];
  if (l?.minutes) m = l.minutes;
  if (l?.category) category = l.category;
  if (l?.notEvent) event = false;
  return { estimated_minutes: m, category, urgency_score: urgency, tags: [], energy_level: l?.energy ?? guessEnergy(text), event };
}

// ---------- A13: energy ----------

const HIGH = W('call|negotiate|confront|plan|strategy|strategise|write|draft|decide|interview|present|presentation|angry|difficult|hard|tricky|pitch|debug|design|analyse|analyze|exam');
const LOW = W('water|tidy|file|sort|order|buy|book|pay|send|chores|errands|errand|wash|laundry|dishes|post|print|scan|forward|reply|text|check|renew|upload|download|backup');

export function guessEnergy(text: string): Energy {
  if (HIGH.test(text)) return 'high';
  if (LOW.test(text)) return 'low';
  return 'medium';
}
