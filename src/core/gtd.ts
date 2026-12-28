// GTD rules (spec §8): Today + focus limit, parallel/sequential projects, and the widget snapshot.
import { lengthOf } from './timers';
import { isLooseToday } from './dayparts';
import { createdAt } from './files';
import { folderFor } from './paths';
import { ymd } from './nlp';
import { compareTasks, isQuickWin } from './views';
import type { Task } from './types';

export const FOCUS_LIMITS = [1, 3, 5, 10] as const;
export type FocusLimit = (typeof FOCUS_LIMITS)[number];

// ---------- Today ----------
// "Today" uses the spec's own `due_date` key: a task is on Today when it is due today or overdue.
// Adding to Today sets due_date to today; the backlog is everything without a date due by today.

export const todayStr = (now = new Date()) => ymd(now);
export const addDaysStr = (n: number, now = new Date()) => ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + n));

export function isOnToday(t: Task, now = new Date()): boolean {
  return t.status !== 'done' && !!t.due_date && t.due_date <= todayStr(now);
}

export function todayTasks(tasks: Task[], now = new Date()): Task[] {
  return tasks.filter((t) => isOnToday(t, now)).sort(compareTasks);
}

/** True if one more task fits on Today. `except` = a task already counted (when editing it). */
export function todayHasRoom(tasks: Task[], limit: number, now = new Date(), except?: string): boolean {
  return todayTasks(tasks, now).filter((t) => t.path !== except && !isLooseToday(t, now)).length < limit;
}

// ---------- projects ----------

export type ProjectFlow = 'parallel' | 'sequential';

export interface ProjectMeta {
  flow: ProjectFlow;
  /** Task ids in the order they must be done (sequential projects; rank keys take over when set). */
  order: string[];
  /** Optional project goal (§8.2). */
  goal_date?: string | null;
  color?: string | null;
}

export const PROJECT_META_FILE = '_project.yaml';
export const DEFAULT_META: ProjectMeta = { flow: 'parallel', order: [] };

export function metaPath(project: string): string {
  return `${folderFor(project)}/${PROJECT_META_FILE}`;
}

export function parseProjectMeta(src: string): ProjectMeta {
  const flow = /^flow:\s*["']?(sequential|parallel)["']?\s*$/m.exec(src)?.[1] as ProjectFlow | undefined;
  const order: string[] = [];
  const flowList = /^order:\s*\[(.*)\]\s*$/m.exec(src);
  if (flowList) order.push(...flowList[1].split(',').map((s) => s.trim().replace(/^["']|["']$/g, '')).filter(Boolean));
  else {
    const block = /^order:\s*\n((?:\s+-\s+.*\n?)*)/m.exec(src);
    if (block) for (const line of block[1].split('\n')) {
      const m = /^\s+-\s+["']?([^"'\s]+)["']?/.exec(line);
      if (m) order.push(m[1]);
    }
  }
  const goal = /^goal_date:\s*["']?(\d{4}-\d{2}-\d{2})["']?\s*$/m.exec(src)?.[1] ?? null;
  const color = /^color:\s*["']?([#\w-]+)["']?\s*$/m.exec(src)?.[1] ?? null;
  return { flow: flow ?? 'parallel', order, goal_date: goal, color };
}

export function serializeProjectMeta(m: ProjectMeta): string {
  return `# Hacer project settings\nflow: ${m.flow}\norder: [${m.order.map((id) => JSON.stringify(id)).join(', ')}]\n${m.goal_date ? `goal_date: "${m.goal_date}"\n` : ''}${m.color ? `color: "${m.color}"\n` : ''}`;
}

/** Creation order: time-based ids sort by creation; others fall back to file name. */
export function byCreation(a: Task, b: Task): number {
  const ca = createdAt(a.id)?.getTime() ?? Number.MAX_SAFE_INTEGER;
  const cb = createdAt(b.id)?.getTime() ?? Number.MAX_SAFE_INTEGER;
  return ca !== cb ? ca - cb : a.path.localeCompare(b.path);
}

/** Tasks of one project in their sequence: ordered ids first, then the rest in creation order. */
export function sequenceOf(tasks: Task[], meta: ProjectMeta): Task[] {
  const pos = new Map(meta.order.map((id, i) => [id, i] as const));
  if (tasks.some((t) => t.rank)) return [...tasks].sort((a, b) => (a.rank && b.rank ? (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0) : a.rank ? -1 : b.rank ? 1 : 0) || (pos.get(a.id) ?? 1e9) - (pos.get(b.id) ?? 1e9) || byCreation(a, b));
  return [...tasks].sort((a, b) => {
    const pa = pos.get(a.id) ?? Number.MAX_SAFE_INTEGER;
    const pb = pos.get(b.id) ?? Number.MAX_SAFE_INTEGER;
    return pa !== pb ? pa - pb : byCreation(a, b);
  });
}

/**
 * In a sequential project only the first unfinished task is actionable; the rest are locked.
 * Returns the set of locked task paths across all projects.
 */
export function lockedTasks(tasks: Task[], metas: Record<string, ProjectMeta>): Set<string> {
  const locked = new Set<string>();
  const byProject = new Map<string, Task[]>();
  for (const t of tasks) byProject.set(t.project, [...(byProject.get(t.project) ?? []), t]);
  for (const [project, list] of byProject) {
    const meta = metas[project];
    if (meta?.flow !== 'sequential') continue;
    let first = true;
    for (const t of sequenceOf(list, meta)) {
      if (t.status === 'done') continue;
      if (first) first = false;
      else locked.add(t.path);
    }
  }
  return locked;
}

export function moveInOrder(meta: ProjectMeta, allIds: string[], id: string, delta: -1 | 1): ProjectMeta {
  const order = [...meta.order.filter((x) => allIds.includes(x)), ...allIds.filter((x) => !meta.order.includes(x))];
  const i = order.indexOf(id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= order.length) return { ...meta, order };
  [order[i], order[j]] = [order[j], order[i]];
  return { ...meta, order };
}

// ---------- AI breakdown (spec §7) ----------

/** Accepts the model reply; returns 3–5 clean step strings or null. */
export function parseBreakdown(reply: string): string[] | null {
  const s = reply.indexOf('[');
  const e = reply.lastIndexOf(']');
  if (s < 0 || e <= s) return null;
  let arr: unknown;
  try {
    arr = JSON.parse(reply.slice(s, e + 1));
  } catch {
    return null;
  }
  if (!Array.isArray(arr)) return null;
  const steps = arr
    .filter((x): x is string => typeof x === 'string')
    .map((x) => x.replace(/^\s*(?:[-*]\s*(?:\[[ xX]\]\s*)?|\d+[.)]\s*)/, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  if (steps.length < 1) return null;
  return steps.slice(0, 5);
}

// ---------- Android widget snapshot (spec §9) ----------

export interface WidgetSnapshot {
  updatedAt: number;
  focusLimit: number;
  top: { title: string; minutes: number; urgency: number; project: string; quick: boolean; due: string | null }[];
  projects: { name: string; open: number; flow: ProjectFlow }[];
  actionable: { title: string; minutes: number; project: string; quick: boolean }[];
}

/** Top tasks for the widget: Today first, then other actionable tasks; capped by the focus limit. */
export function widgetSnapshot(tasks: Task[], metas: Record<string, ProjectMeta>, focusLimit: number, now = new Date()): WidgetSnapshot {
  const locked = lockedTasks(tasks, metas);
  const open = tasks.filter((t) => t.status !== 'done' && !locked.has(t.path));
  const today = todayTasks(open, now);
  const rest = open.filter((t) => !isOnToday(t, now)).sort(compareTasks);
  const ranked = [...today, ...rest];
  const toItem = (t: Task) => ({ title: t.title, minutes: lengthOf(t), urgency: t.urgency_score, project: t.project, quick: isQuickWin(t), due: t.due_date });
  const counts = new Map<string, number>();
  for (const t of open) counts.set(t.project, (counts.get(t.project) ?? 0) + 1);
  return {
    updatedAt: now.getTime(),
    focusLimit,
    top: ranked.slice(0, Math.min(3, focusLimit)).map(toItem),
    projects: [...counts.entries()].sort((a, b) => (a[0] === 'Inbox' ? -1 : b[0] === 'Inbox' ? 1 : a[0].localeCompare(b[0]))).map(([name, n]) => ({ name, open: n, flow: metas[name]?.flow ?? 'parallel' })),
    actionable: ranked.slice(0, 12).map((t) => ({ title: t.title, minutes: lengthOf(t), project: t.project, quick: isQuickWin(t) })),
  };
}
