// Round 3 core: pipeline mirror (S19), statuses (S19), snooze (S22), dependencies (S24),
// rollover modes (S23), T-shirt sizes (D27), chips (S20), auto-archive.
import { addDays, ymd } from './dates';
import { IMPORTANT_TAG, type Chip, type PipelineState, type Task } from './types';

// ---------- S19 pipeline mirror (D18) ----------

export function derivePipeline(t: Task, openIds: Set<string> = new Set(), now = new Date()): PipelineState {
  if (t.status === 'done') return 'done';
  if (t.tags.includes('waiting') || (t.blocked_by ?? []).some((id) => openIds.has(id))) return 'blocked';
  const today = ymd(now);
  if (t.start_date && t.start_date > today) return 'later';
  if (t.due_date && t.due_date <= today) return 'today';
  if (t.project === 'Inbox' && !t.due_date && !t.due_week) return 'inbox';
  return 'later';
}

/** What a hand edit of `pipeline_state` (Obsidian, Zapier) means for Hacer's own fields. */
export function applyPipeline(t: Task, want: PipelineState, now = new Date()): Partial<Task> {
  const today = ymd(now);
  switch (want) {
    case 'done':
      return { status: 'done', completed_at: t.completed_at ?? now.toISOString() };
    case 'today':
      return { status: t.status === 'done' ? 'todo' : t.status, due_date: today, due_week: null, ...(t.start_date && t.start_date > today ? { start_date: null } : {}) };
    case 'later':
      return { status: t.status === 'done' ? 'todo' : t.status, due_date: t.due_date && t.due_date > today ? t.due_date : null };
    case 'inbox':
      return { status: t.status === 'done' ? 'todo' : t.status, due_date: null, due_week: null, start_date: null, project: 'Inbox' };
    case 'blocked':
      return { tags: [...new Set([...t.tags, 'waiting'])] };
  }
}

// ---------- S19 status wheel ----------

export const DEFAULT_STATUSES = ['In progress', 'Left voicemail', 'Waiting on reply', 'Needs info', 'Booked'];

/** A stable colour for a status name (text carries the meaning; colour is a hint). */
export function statusHue(name: string): number {
  let h = 0;
  for (const c of name.toLowerCase()) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}

// ---------- S22 snooze ----------

export function isSnoozed(t: Pick<Task, 'snoozed_until'>, now = new Date()): boolean {
  if (!t.snoozed_until) return false;
  const d = new Date(t.snoozed_until);
  return !Number.isNaN(d.getTime()) && d > now;
}

/** ISO with the local UTC offset (D28): the same moment on every device. */
export function isoLocal(d: Date): string {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const p = (n: number) => String(Math.floor(Math.abs(n))).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00${sign}${p(off / 60)}:${p(off % 60)}`;
}

export function snoozePicks(now = new Date()): { label: string; at: Date }[] {
  const at = (days: number, h: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, h, 0);
  const sat = (6 - now.getDay() + 7) % 7 || 7;
  const mon = (8 - now.getDay()) % 7 || 7;
  const picks = [{ label: 'Later today', at: new Date(now.getTime() + 3 * 3_600_000) }];
  if (now.getHours() < 17) picks.push({ label: 'This evening', at: at(0, 18) });
  picks.push({ label: 'Tomorrow morning', at: at(1, 9) }, { label: 'This weekend', at: at(sat, 9) }, { label: 'Next week', at: at(mon, 9) });
  return picks;
}

// ---------- S24 dependencies ----------

/** Paths of tasks that wait for an open task. */
export function blockedPaths(tasks: Task[]): Set<string> {
  const open = new Set(tasks.filter((t) => t.status !== 'done').map((t) => t.id));
  return new Set(tasks.filter((t) => t.status !== 'done' && (t.blocked_by ?? []).some((id) => open.has(id))).map((t) => t.path));
}

/** Would making `task` wait for `blocker` create a loop? */
export function createsLoop(tasks: Task[], task: string, blocker: string): boolean {
  const byId = new Map(tasks.map((t) => [t.id, t] as const));
  const seen = new Set<string>();
  const stack = [blocker];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === task) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(byId.get(id)?.blocked_by ?? []));
  }
  return false;
}

// ---------- S24 time of day (D23) ----------

export function optimalTime(t: Task): 'morning' | 'afternoon' | null {
  if (t.optimal_time === 'morning' || t.optimal_time === 'afternoon') return t.optimal_time;
  if (t.energy_level === 'high') return 'morning';
  if (t.energy_level === 'low') return 'afternoon';
  return null;
}

// ---------- S23 rollover ----------

export type RolloverMode = 'snowball' | 'morning' | 'clean';

/** Unfinished tasks from before today that a rollover would touch (repeats, events, snoozed are left alone). */
export function missedTasks(tasks: Task[], now = new Date()): Task[] {
  const today = ymd(now);
  return tasks.filter((t) => t.status !== 'done' && t.due_date && t.due_date < today && !t.recurrence && !t.tags.includes('event') && !isSnoozed(t, now));
}

export function daysOverdue(t: Task, now = new Date()): number {
  if (!t.due_date) return 0;
  const [y, m, d] = t.due_date.split('-').map(Number);
  return Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - new Date(y, m - 1, d).getTime()) / 86_400_000);
}

// ---------- D27 T-shirt sizes ----------

export const SIZE_LABEL: Record<number, string> = { 5: 'XS', 15: 'S', 30: 'M', 60: 'L', 120: 'XL' };

// ---------- S20 chips ----------

const SAFE = /^(https?:|tel:|sms:|mailto:|geo:|dropbox:|gdrive:|msteams:|zoommtg:|whatsapp:)/i;
export const isSafeChip = (c: Chip) => SAFE.test(c.uri.trim());

/** Phone numbers, emails and meeting links in text, as suggested chips. */
export function suggestChips(text: string, existing: Chip[] = []): Chip[] {
  const have = new Set(existing.map((c) => c.uri));
  const out: Chip[] = [];
  const add = (c: Chip) => !have.has(c.uri) && !out.some((x) => x.uri === c.uri) && out.push(c);
  for (const m of text.matchAll(/https?:\/\/[^\s)>\]]+/g)) {
    const url = m[0].replace(/[.,;]+$/, '');
    const host = (() => {
      try {
        return new URL(url).hostname;
      } catch {
        return '';
      }
    })();
    if (/zoom\.us|meet\.google\.com|teams\.microsoft\.com|teams\.live\.com|whereby\.com|webex\.com/.test(host)) add({ type: 'meeting', name: /zoom/.test(host) ? 'Zoom' : /meet\.google/.test(host) ? 'Meet' : /teams/.test(host) ? 'Teams' : 'Meeting', uri: url });
    else if (host) add({ type: 'url', name: host.replace(/^www\./, ''), uri: url });
  }
  for (const m of text.matchAll(/(?:^|\s)([\w.+-]+@[\w-]+\.[\w.-]+)/g)) add({ type: 'contact', name: m[1], uri: `mailto:${m[1]}` });
  for (const m of text.matchAll(/(?:^|\s)(\+?\d[\d ()-]{7,}\d)/g)) add({ type: 'contact', name: m[1].trim(), uri: `tel:${m[1].replace(/[^\d+]/g, '')}` });
  return out;
}

// ---------- auto-archive ----------

export function archivable(tasks: Task[], days: number, now = new Date()): Task[] {
  if (!days) return [];
  const cutoff = addDays(now, -days).getTime();
  return tasks.filter((t) => t.status === 'done' && t.completed_at && Date.parse(t.completed_at) < cutoff && !t.recurrence);
}

// ---------- Eisenhower (S9) ----------

export type Quadrant = 'do' | 'plan' | 'delegate' | 'drop';
export function quadrantOf(t: Task): Quadrant {
  const important = t.tags.includes(IMPORTANT_TAG);
  const urgent = t.urgency_score >= 4;
  return important && urgent ? 'do' : important ? 'plan' : urgent ? 'delegate' : 'drop';
}
export function quadrantPatch(t: Task, q: Quadrant): Partial<Task> {
  const tags = t.tags.filter((x) => x !== IMPORTANT_TAG);
  const important = q === 'do' || q === 'plan';
  const urgent = q === 'do' || q === 'delegate';
  return { tags: important ? [...tags, IMPORTANT_TAG] : tags, urgency_score: urgent ? Math.max(4, t.urgency_score) : Math.min(3, t.urgency_score) };
}
