// Carries out what the assistant asks for with habits, goals, templates, timers, planning, projects and layout,
// through the same code the screens use. Each one records how to put back just what it changed.
// (Tasks, @lists, settings and keys are in assistant.ts.)
import { applyLayout, cleanLayout, countdown, editMilestones, findNamed, goalPath, goalReport, goalsFromFiles, goalTotal, habitReport, isDone, addEntry, addMilestone, leftOf, lengthOf, lockedTasks, merge3, metaPath, newGoal, newHabit, pauseHabit, planReport, putOff, restOfDay, resumeHabit, setMilestone, taskTemplates, timerReport, timersOf, todayStr, typicalDay, paceSamples, UNDONE, usualTime, WORKFLOWS, at, addDays, ymd, type AssistantAccess, type Goal, type Habit, type HabitFields, type Mutation, type MutationOf, type Named, type RestOfDay, type Run, type Task, type Timer } from '../core';
import { localDb } from '../storage/db';
import type { LocalFile } from '../storage/repo';
import { externalBusy, readBusy } from './calendarSync';
import { cardStore } from './cards';
import { settings } from './settings';
import { archivedFromFiles, habitsFromFiles, logsFromFiles, metasFromFiles, tasksFromFiles, type TaskService } from './taskService';
import { askToRing, timers } from './timers';

/** A change that couldn't be made, with a message for the user. */
export class ActionError extends Error {}

/** How to take one change back. */
export interface Undo {
  restore: { path: string; content: string | null }[];
  /** Files that others may have changed since: only this change is taken out of them. */
  edits?: { path: string; before: string | null; after: string | null }[];
  /** Settings as they were before (top-level keys). */
  settings?: Record<string, unknown>;
  /** A habit as it was (null = there wasn't one), and its place in the list. */
  habit?: { id: string; before: Habit | null; index: number };
  /** One habit's entry for one day. */
  log?: { id: string; date: string; before: string | number | boolean | null | undefined };
  /** A timer as it was; `run` null = it wasn't kept, `stopped` = it had been stopped. */
  timer?: { key: string; run: Run | null; stopped: boolean };
  /** Tasks a day plan moved: undone, that doesn't count as putting them off. */
  planned?: string[];
  /** Where a deleted task went in the bin. */
  bin?: string;
  /** The task whose calendar event this change added (Undo removes the event)… */
  calendarAdded?: string;
  /** …or removed (Undo adds it back). */
  calendarRemoved?: string;
}

/** `answer` is shown under the reply: worked out by the app, so its numbers are right. */
export interface Done {
  undo?: Undo;
  answer?: string;
}

export type FeatureAction = Exclude<Mutation['action'], 'CREATE_TASK' | 'UPDATE_TASK' | 'APPEND_SUBTASKS' | 'COMPLETE_TASK' | 'DELETE_TASK' | 'CREATE_CONTEXT' | 'REMOVE_CONTEXT' | 'CREATE_CATEGORY' | 'REMOVE_CATEGORY' | 'UPDATE_SETTINGS' | 'SET_AI_KEY' | 'REMOVE_AI_KEY' | 'SYNC_NOW' | 'OPEN_SETTINGS'>;

const q = (s: string) => `“${s}”`;

async function habitOf(s: TaskService, ref: string): Promise<{ h: Habit; index: number }> {
  const all = await s.habits();
  const h = findNamed(all, ref);
  if (!h) throw new ActionError(`There’s no habit called ${q(ref)}.`);
  return { h, index: all.indexOf(h) };
}
async function goalOf(ref: string): Promise<{ name: string; goal: Goal }> {
  const all = goalsFromFiles(await localDb.files.all());
  const hit = findNamed(Object.keys(all).map((n) => ({ id: n, name: n })), ref);
  if (!hit) throw new ActionError(`There’s no goal called ${q(ref)}.`);
  return { name: hit.name, goal: all[hit.name] };
}
async function templateOf(ref: string) {
  const all = taskTemplates(await localDb.files.all());
  const hit = findNamed(all.map((t): Named & { t: typeof t } => ({ id: t.path, name: t.name, t })), ref);
  if (!hit) throw new ActionError(`There’s no template called ${q(ref)}.`);
  return hit.t;
}
async function taskOf(s: TaskService, id: string): Promise<Task> {
  const t = await s.byId(id);
  if (!t) throw new ActionError('That task isn’t there any more.');
  return t;
}

/** Run a change and note what it did to these files. */
async function tracked(s: TaskService, paths: string[], run: () => Promise<unknown>): Promise<Undo> {
  const before = await Promise.all(paths.map((p) => s.readRaw(p)));
  await run();
  const after = await Promise.all(paths.map((p) => s.readRaw(p)));
  return { restore: [], edits: paths.map((path, i) => ({ path, before: before[i], after: after[i] })).filter((e) => e.before !== e.after) };
}

/** A habit from what was said: an amount (or a unit) makes it one you count. */
function withFields(h: Habit, f: HabitFields): Habit {
  const target = f.target ?? h.target;
  const counted = f.target !== undefined ? target > 1 || !!(f.unit ?? h.unit) : f.unit ? true : h.kind === 'count';
  return {
    ...h,
    ...(f.name ? { name: f.name } : {}),
    ...(f.icon ? { icon: f.icon } : {}),
    ...(f.unit !== undefined ? { unit: f.unit } : {}),
    ...(f.step ? { step: f.step } : {}),
    ...(f.cue !== undefined ? { cue: f.cue } : {}),
    ...(f.small !== undefined ? { small: f.small } : {}),
    ...(f.why !== undefined ? { why: f.why } : {}),
    ...(f.remind !== undefined ? { remind: f.remind } : {}),
    ...(f.per_week !== undefined ? { perWeek: f.per_week, days: f.per_week ? [0, 1, 2, 3, 4, 5, 6] : (f.days ?? h.days) } : f.days ? { days: f.days } : {}),
    kind: counted ? 'count' : 'bool',
    target: counted ? target : 1,
  };
}
const habitUndo = (id: string, before: Habit | null, index: number): Done => ({ undo: { restore: [], habit: { id, before, index } } });

// ---------- timers ----------

async function timerList(): Promise<Timer[]> {
  await timers.load();
  return timersOf(tasksFromFiles(await localDb.files.all()), timers.get());
}
/** The timer meant: the task's, or the only one that's on. */
async function timerFor(id: string | undefined, phases: Timer['phase'][], none: string): Promise<Timer> {
  const all = (await timerList()).filter((t) => phases.includes(t.phase) && (id ? t.id === id : t.phase !== 'waiting'));
  if (all.length === 1 || (id && all.length)) return all[0];
  if (!all.length) throw new ActionError(none);
  throw new ActionError(`More than one timer is on: ${all.map((t) => t.title).join(', ')}. Say which one.`);
}
/** Change a timer, noting how it was. */
async function onTimer(r: Pick<Timer, 'key'>, change: () => Promise<unknown>): Promise<Undo> {
  const was = timers.get();
  const run = was.runs.find((x) => x.key === r.key) ?? null;
  const stopped = was.stopped.includes(r.key);
  await change();
  return { restore: [], timer: { key: r.key, run, stopped } };
}

// ---------- the day ----------

/** The app's own plan for the rest of today. With `seen`, only from what the assistant is allowed to know. */
export async function dayPlan(files: LocalFile[], o: { relax?: number; keep?: string[]; move?: string[]; seen?: AssistantAccess } = {}): Promise<{ plan: RestOfDay; evening: boolean }> {
  const now = new Date();
  const s = settings.get();
  const tasks = tasksFromFiles(files);
  const evening = s.eveningPlan.on && now >= at(ymd(now), s.eveningPlan.time);
  const learn = s.learnTimes && (o.seen?.history ?? true);
  const busy = (o.seen?.calendar ?? true) ? externalBusy(await readBusy(now, at(ymd(addDays(now, 1)), '04:00')), tasks) : [];
  return { plan: restOfDay({ tasks, archived: archivedFromFiles(files), logs: logsFromFiles(files), locked: lockedTasks(tasks, metasFromFiles(files)), busy, now, evening, focusLimit: s.focusLimit, learn, relax: o.relax, keep: o.keep, move: o.move }), evening };
}

/** How long tasks really take, and how often each was put off: only when the assistant may know. */
export function learnedFacts(files: LocalFile[], tasks: Task[]): { usual: (t: Task) => number | null; putOff: (t: Task) => number; typical: number | null } {
  const logs = logsFromFiles(files);
  const all = settings.get().learnTimes ? [...tasks, ...archivedFromFiles(files)] : [];
  const samples = paceSamples(all, logs);
  const off = new Map(putOff(tasks, logs, 1).map((x) => [x.task.id, x.times]));
  return { usual: (t) => usualTime(t, samples)?.minutes ?? null, putOff: (t) => off.get(t.id) ?? 0, typical: typicalDay(all, logs) };
}

const saveLayout = async (layout: ReturnType<typeof cleanLayout>): Promise<Done> => {
  const prev = settings.get().layout;
  await settings.update({ layout });
  return { undo: { restore: [], settings: { layout: prev } } };
};

type Run1<A extends FeatureAction> = (s: TaskService, m: MutationOf<A>) => Promise<Done>;

/** Every action in the registry that isn't handled in assistant.ts has to be here, or this doesn't compile. */
export const ACTIONS: { [A in FeatureAction]: Run1<A> } = {
  CREATE_PROJECT: async (s, m) => ({ undo: await tracked(s, [metaPath(m.name)], () => s.createProject(m.name)) }),
  UPDATE_PROJECT: async (s, m) => ({
    undo: await tracked(s, [metaPath(m.project)], async () => {
      if (m.flow) await s.setProjectFlow(m.project, m.flow);
      if (m.by !== undefined) await s.writeMeta(m.project, { ...(await s.projectMeta(m.project)), goal_date: m.by });
    }),
  }),

  CREATE_HABIT: async (s, m) => {
    const all = await s.habits();
    if (all.some((h) => h.name.toLowerCase() === m.payload.name.toLowerCase())) throw new ActionError(`You already have a habit called ${q(m.payload.name)}.`);
    const h = await s.saveHabit(withFields(newHabit(), m.payload));
    if (h.remind) void askToRing();
    return habitUndo(h.id, null, all.length);
  },
  UPDATE_HABIT: async (s, m) => {
    const { h, index } = await habitOf(s, m.habit);
    await s.saveHabit(withFields(h, m.payload));
    if (m.payload.remind) void askToRing();
    return habitUndo(h.id, h, index);
  },
  LOG_HABIT: async (s, m) => {
    const { h } = await habitOf(s, m.habit);
    const date = m.date ?? todayStr();
    const before = await s.changeLog(date, h.id, (cur) => {
      if (m.add !== undefined) return h.kind === 'bool' ? m.add > 0 : Math.max(0, Math.round(((typeof cur === 'number' ? cur : cur === true ? h.target : 0) + m.add) * 100) / 100);
      if (h.kind === 'bool') return typeof m.value === 'number' ? m.value > 0 : (m.value ?? true);
      return m.value === true ? Math.max(h.target, typeof cur === 'number' ? cur : 0) : m.value === false ? 0 : (m.value ?? h.target);
    });
    const now = (await s.journal(date)).habits[h.id];
    const answer = h.kind === 'count' && typeof now === 'number' ? `${h.name}: ${now} of ${h.target}${h.unit ? ` ${h.unit}` : ''}${isDone(h, now) ? ' ✓' : ''}` : undefined;
    return { undo: { restore: [], log: { id: h.id, date, before } }, ...(answer ? { answer } : {}) };
  },
  PAUSE_HABIT: async (s, m) => {
    const { h, index } = await habitOf(s, m.habit);
    await s.saveHabit(pauseHabit(h, m.until ?? null));
    return habitUndo(h.id, h, index);
  },
  RESUME_HABIT: async (s, m) => {
    const { h, index } = await habitOf(s, m.habit);
    const next = resumeHabit(h);
    if (next === h) throw new ActionError(`${h.name} isn’t paused.`);
    await s.saveHabit(next);
    return habitUndo(h.id, h, index);
  },
  DELETE_HABIT: async (s, m) => {
    const { h, index } = await habitOf(s, m.habit);
    await s.removeHabit(h.id);
    return habitUndo(h.id, h, index);
  },
  GET_HABIT_PROGRESS: async (s, m) => {
    const { habits, logs } = habitsFromFiles(await localDb.files.all());
    const list = m.habit ? [(await habitOf(s, m.habit)).h] : habits;
    return { answer: habitReport(list, logs, new Date(), settings.get().forgivingStreaks) };
  },

  CREATE_GOAL: async (s, m) => {
    const { milestones, by, habit, ...f } = m.payload;
    const h = habit ? (await habitOf(s, habit)).h.id : null;
    const goal = editMilestones(newGoal({ why: f.why ?? '', target: f.target ?? null, unit: f.target ? (f.unit ?? '') : '', habit: h }), milestones ?? []);
    let project: string | null = null;
    const paths = await s.livePaths();
    // It may use a project you already have, so both of its files are looked at before and after.
    const meta = new Map<string, string | null>();
    for (const p of paths) if (/\/_project\.yaml$/i.test(p)) meta.set(p, await s.readRaw(p));
    project = await s.createGoal(m.name, goal, by ?? null);
    if (!project) throw new ActionError(`You already have a goal called ${q(m.name)}, or that name can’t be used.`);
    const mp = metaPath(project);
    return { undo: { restore: [], edits: [{ path: goalPath(project), before: null, after: await s.readRaw(goalPath(project)) }, { path: mp, before: meta.get(mp) ?? null, after: await s.readRaw(mp) }].filter((e) => e.before !== e.after) } };
  },
  UPDATE_GOAL: async (s, m) => {
    const { name } = await goalOf(m.goal);
    const { by, habit, ...f } = m.payload;
    const h = habit ? (await habitOf(s, habit)).h.id : habit;
    return {
      undo: await tracked(s, [goalPath(name), metaPath(name)], async () => {
        await s.changeGoal(name, (g) => ({ ...g, ...f, ...(h !== undefined ? { habit: h } : {}) }));
        if (by !== undefined) await s.writeMeta(name, { ...(await s.projectMeta(name)), goal_date: by });
      }),
    };
  },
  LOG_GOAL: async (s, m) => {
    const { name, goal } = await goalOf(m.goal);
    const amount = m.amount ?? (m.total !== undefined ? m.total - goalTotal(goal) : 0);
    if (!amount && !m.note) throw new ActionError(`${name} is already at ${goalTotal(goal)}.`);
    const undo = await tracked(s, [goalPath(name)], () => s.changeGoal(name, (g) => addEntry(g, { amount, note: m.note })));
    const files = await localDb.files.all();
    return { undo, answer: goalReport([[name, goalsFromFiles(files)[name]]], metasFromFiles(files)) };
  },
  ADD_MILESTONES: async (s, m) => {
    const { name } = await goalOf(m.goal);
    const undo = await tracked(s, [goalPath(name)], () => s.changeGoal(name, (g) => m.milestones.reduce(addMilestone, g)));
    if (!undo.edits?.length) throw new ActionError(`${name} already has ${m.milestones.length === 1 ? 'that milestone' : 'those milestones'}.`);
    return { undo };
  },
  SET_MILESTONE: async (s, m) => {
    const { name, goal } = await goalOf(m.goal);
    const hit = findNamed(goal.milestones.map((x) => ({ id: x.text, name: x.text })), m.milestone);
    if (!hit) throw new ActionError(`${name} has no milestone called ${q(m.milestone)}.`);
    return { undo: await tracked(s, [goalPath(name)], () => s.changeGoal(name, (g) => setMilestone(g, hit.name, m.done))) };
  },
  DELETE_GOAL: async (s, m) => {
    const { name } = await goalOf(m.goal);
    return { undo: await tracked(s, [goalPath(name)], () => s.removeGoal(name)) };
  },
  GET_GOAL_PROGRESS: async (_s, m) => {
    const files = await localDb.files.all();
    const all = Object.entries(goalsFromFiles(files));
    const one = m.goal ? (await goalOf(m.goal)).name : null;
    return { answer: goalReport(one ? all.filter(([n]) => n === one) : all, metasFromFiles(files)) };
  },

  CREATE_TEMPLATE: async (s, m) => {
    const path = await s.saveTaskTemplate(m.name, m.items);
    if (!path) throw new ActionError(`You already have a template called ${q(m.name)}.`);
    return { undo: { restore: [{ path, content: null }] } };
  },
  UPDATE_TEMPLATE: async (s, m) => {
    const t = await templateOf(m.template);
    const drop = new Set((m.remove ?? []).map((x) => x.toLowerCase()));
    const unknown = (m.remove ?? []).find((x) => !t.items.some((i) => i.toLowerCase() === x.toLowerCase()));
    if (unknown && !m.items) throw new ActionError(`${t.name} has no ${q(unknown)} in it.`);
    const kept = (m.items ?? t.items).filter((x) => !drop.has(x.toLowerCase()));
    const items = [...kept, ...(m.add ?? []).filter((x) => !kept.some((k) => k.toLowerCase() === x.toLowerCase()))];
    if (!items.length) throw new ActionError('A template needs at least one item. Delete it instead?');
    const before = await s.readRaw(t.path);
    const path = await s.saveTaskTemplate(m.name ?? t.name, items, t.path);
    if (!path) throw new ActionError(`You already have a template called ${q(m.name ?? t.name)}.`);
    return { undo: { restore: [...(path !== t.path ? [{ path, content: null }] : []), { path: t.path, content: before }] } };
  },
  DELETE_TEMPLATE: async (s, m) => {
    const t = await templateOf(m.template);
    const before = await s.readRaw(t.path);
    await s.removeTaskTemplate(t.path);
    return { undo: { restore: [{ path: t.path, content: before }] } };
  },
  USE_TEMPLATE: async (s, m) => {
    const tpl = await templateOf(m.template);
    if (m.target_id) {
      const t = await taskOf(s, m.target_id);
      const before = await s.readRaw(t.path);
      await s.applyTaskTemplate(t.path, tpl.path);
      return { undo: { restore: [{ path: t.path, content: before }] } };
    }
    const t = await s.addFromTaskTemplate(tpl.path, { title: m.title, due_date: m.due_date });
    if (!t) throw new ActionError('Couldn’t make a task from that template.');
    return { undo: { restore: [{ path: t.path, content: null }] } };
  },
  SAVE_AS_TEMPLATE: async (s, m) => {
    const t = await taskOf(s, m.target_id);
    if (!t.subtasks.length) throw new ActionError(`${q(t.title)} has no steps to save.`);
    const name = m.name ?? t.title;
    const path = await s.saveTaskTemplate(name, t.subtasks.map((x) => x.text));
    if (!path) throw new ActionError(`You already have a template called ${q(name)}.`);
    return { undo: { restore: [{ path, content: null }] } };
  },

  START_TIMER: async (s, m) => {
    let t: Task;
    const undo: Undo = { restore: [] };
    if (m.target_id) t = await taskOf(s, m.target_id);
    else {
      const made = await s.createStructured({ title: m.title!, due_date: todayStr(), ...(m.minutes ? { estimated_minutes: 30, duration: m.minutes } : {}) }, 'assistant');
      if (!made) throw new ActionError('Couldn’t make a task for that timer.');
      t = made;
      undo.restore.push({ path: t.path, content: null });
    }
    if (t.status === 'done') throw new ActionError(`${q(t.title)} is already done.`);
    const on = (await timerList()).find((x) => x.id === t.id && (x.phase === 'running' || x.phase === 'paused'));
    if (on?.phase === 'running') throw new ActionError(`Its timer is already running: ${countdown(leftOf(on))} left.`);
    if (on) return { undo: await onTimer(on, () => timers.resume(on)) };
    const minutes = m.minutes ?? lengthOf(t);
    await timers.start(t, minutes);
    const run = timers.get().runs.find((r) => r.id === t.id && r.byHand);
    void askToRing();
    return { undo: { ...undo, ...(run ? { timer: { key: run.key, run: null, stopped: false } } : {}) } };
  },
  PAUSE_TIMER: async (_s, m) => {
    const r = await timerFor(m.target_id, ['running'], 'No timer is running.');
    return { undo: await onTimer(r, () => timers.pause(r)), answer: `${r.title}: paused with ${countdown(leftOf(r))} left` };
  },
  RESUME_TIMER: async (_s, m) => {
    const r = await timerFor(m.target_id, ['paused'], 'No timer is paused.');
    return { undo: await onTimer(r, () => timers.resume(r)) };
  },
  ADD_TIMER_TIME: async (_s, m) => {
    const r = await timerFor(m.target_id, m.target_id ? ['running', 'paused', 'over', 'waiting'] : ['running', 'paused', 'over'], 'No timer is on.');
    const undo = await onTimer(r, () => timers.more(r, m.minutes));
    const now = (await timerList()).find((x) => x.key === r.key);
    return { undo, ...(now ? { answer: `${r.title}: ${countdown(leftOf(now))} left` } : {}) };
  },
  STOP_TIMER: async (s, m) => {
    const r = await timerFor(m.target_id, m.target_id ? ['running', 'paused', 'over', 'waiting'] : ['running', 'paused', 'over'], 'No timer is on.');
    return { undo: await onTimer(r, () => timers.quit({ service: s }, r)) };
  },
  GET_TIMERS: async () => ({ answer: timerReport(await timerList()) }),

  GET_DAY_PLAN: async () => ({ answer: planReport((await dayPlan(await localDb.files.all())).plan) }),
  PLAN_REST_OF_DAY: async (s, m) => {
    const { plan, evening } = await dayPlan(await localDb.files.all(), { relax: m.relax_minutes, keep: m.keep, move: m.move });
    const moves = plan.wait.filter((w) => w.to).map((w) => ({ path: w.task.path, to: w.to! }));
    const answer = planReport(plan);
    if (!moves.length) return { answer };
    const restore = await Promise.all(moves.map(async (x) => ({ path: x.path, content: await s.readRaw(x.path) })));
    await s.applyDayPlan(moves, evening);
    if (evening) await cardStore.remove(`evening-${todayStr()}`);
    return { undo: { restore, planned: plan.wait.filter((w) => w.to).map((w) => w.task.id) }, answer: answer.replace('Can wait:', 'Moved:') };
  },

  UPDATE_LAYOUT: (_s, m) => saveLayout(applyLayout(settings.get().layout, m)),
  USE_LAYOUT: (_s, m) => saveLayout(cleanLayout(WORKFLOWS.find((w) => w.id === m.layout)?.layout)),
};

export const isFeatureAction = (m: Mutation): m is MutationOf<FeatureAction> => m.action in ACTIONS;
export const runFeature = (s: TaskService, m: MutationOf<FeatureAction>): Promise<Done> => (ACTIONS[m.action] as Run1<FeatureAction>)(s, m);

/** Take back what these actions did, leaving anything that came after. */
export async function undoFeature(s: TaskService, u: Undo): Promise<void> {
  for (const id of u.planned ?? []) await s.appendHistory(id, { t: Date.now(), type: 'edited', note: UNDONE });
  if (u.habit) {
    if (u.habit.before) await s.putHabitBack(u.habit.before, u.habit.index);
    else await s.removeHabit(u.habit.id);
  }
  if (u.log) await s.changeLog(u.log.date, u.log.id, () => u.log!.before);
  if (u.timer) await timers.putBack(u.timer.key, u.timer.run, u.timer.stopped);
  for (const e of [...(u.edits ?? [])].reverse()) {
    const now = await s.readRaw(e.path);
    // A goal's log keeps growing: take this change out, not everything written after it.
    const mixed = now !== null && now !== e.after && e.before !== null && e.after !== null && e.path.toLowerCase().endsWith('.md');
    await s.writeRaw(e.path, mixed ? merge3(e.after, now!, e.before!) : e.before);
  }
}
