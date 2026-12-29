// Capture → triage → file, and every change to task files (spec §3, plan §3–§9, addenda 11–23).
// Offline first (D1): Stage 1 rules, else the offline classifier, write the file within a second;
// AI refines it later unless you've edited it. Every change is also appended to the task's history.
import { AiAuthError, AiNotConfiguredError, AiRateLimitError, AiUnavailableError, breakdownWithLlm, triageWithLlm } from '../ai/llm';
import { keyVault } from '../ai/keyVault';
import { isOnline } from '../adapters/platform';
import {
  DEFAULT_META,
  EVENT_TAG,
  IMPORTANT_TAG,
  INBOX,
  INCUBATOR,
  NAG_TAG,
  PROJECT_META_FILE,
  TEMPLATES,
  TRASH,
  appendLine,
  areaOf,
  buildTask,
  byCreation,
  classifyOffline,
  cleanProject,
  diffTask,
  fileStem,
  firstOn,
  folderFor,
  historyPath,
  importShared,
  instanceId,
  instantiateTemplate,
  isActiveTaskPath,
  isIncubatorPath,
  isTaskContent,
  keyAbove,
  learn,
  MINUTES,
  UNDONE,
  dayAndWhen,
  paceSamples,
  timeSpent,
  toSize,
  usualTime,
  dayFor,
  isArranging,
  isDeadlinePart,
  looksLikeEvent,
  metaPath,
  migratedPath,
  moveInOrder,
  newId,
  newNoteContent,
  noteTitle,
  addDays,
  daysBetween,
  parseYmd,
  absReminder,
  nextOccurrence,
  parseLog,
  parseProjectMeta,
  parseQuickAdd,
  roundMinutes,
  parseTaskFile,
  repeatStart,
  serializeProjectMeta,
  serializeTask,
  stage1,
  suggestRec,
  templateFromTasks,
  parseTaskTemplate,
  matchProject,
  type Goal,
  goalPath,
  isProjectFolderName,
  newGoal,
  parseGoal,
  projectOf,
  serializeGoal,
  serializeTaskTemplate,
  taskTemplatePath,
  type TaskTemplate,
  todayHasRoom,
  todayStr,
  uniquePath,
  type Category,
  type HistoryEvent,
  type Learned,
  type Minutes,
  type ProjectFlow,
  type ProjectMeta,
  type Source,
  type Status,
  type SubTask,
  type Task,
  type TaskMeta,
  type TriageResult,
} from '../core';
import {
  EVENT_TEMPLATES,
  HABITS_PATH,
  isJournalPath,
  rememberGoal,
  applyPipeline,
  CONTEXT_WORDS,
  contextTag,
  dayLabel,
  isWeekBasedRec,
  nextWeekOccurrence,
  weekLabel,
  type TaskFields,
  type Draft,
  archivable,
  blockedPaths,
  createsLoop,
  derivePipeline,
  dueSpawns,
  guessIcon,
  guessTemplate,
  isEventPath,
  isoLocal,
  journalPath,
  milestoneContent,
  missedTasks,
  fromMonday,
  habitId,
  parseHabits,
  parseJournal,
  parseMilestone,
  parsePrep,
  serializeHabits,
  serializeJournal,
  type Chip,
  type DayLog,
  REST,
  SMALL,
  type Habit,
  type Milestone,
  type PipelineState,
  type RolloverMode,
} from '../core';
import { batchStore, recordingStore, undoHistory } from './undoHistory';
import type { Capture, LocalDb, LocalFile, Slot } from '../storage/repo';
import { cardStore } from './cards';
import { showSnackbar } from './events';
import type { AppSettings } from './settings';

const CONCURRENCY = 3;

export type TaskPatch = Partial<Omit<TaskMeta, 'id'>> & { notes?: string; subtasks?: SubTask[]; project?: string };

/** Calendar writes, provided by the app layer (Android CalendarContract, Google Calendar API, or a link). */
export interface CalendarPort {
  /** Create or update the event for a task; returns the stored reference ("google/primary/abc"). */
  upsert(t: Task): Promise<string | null>;
  remove(ref: string): Promise<void>;
  /** Name shown in "Added to Samsung Calendar". */
  label(): string;
}

const parseCache = new Map<string, { content: string; task: Task | null }>();
/** Active task files (Inbox + projects), parsed. Notes, Incubator, Templates, bin and history are excluded. */
export function tasksFromFiles(files: LocalFile[], filter: (p: string) => boolean = isActiveTaskPath): Task[] {
  const out: Task[] = [];
  for (const f of files) {
    if (f.deleted || !filter(f.path)) continue;
    const hit = parseCache.get(f.path);
    if (hit && hit.content === f.content) {
      if (hit.task) out.push(hit.task);
      continue;
    }
    if (!isTaskContent(f.content) && f.content.trim()) {
      parseCache.set(f.path, { content: f.content, task: null });
      continue; // a note (A14)
    }
    const t = parseTaskFile(f.path, f.content, newId);
    parseCache.set(f.path, { content: f.content, task: t });
    out.push(t);
  }
  return out;
}

export const incubatorFromFiles = (files: LocalFile[]) => tasksFromFiles(files, isIncubatorPath);
export const trashFromFiles = (files: LocalFile[]) => tasksFromFiles(files, (p) => areaOf(p) === 'trash' && p.toLowerCase().endsWith('.md'));
export const archivedFromFiles = (files: LocalFile[]) => tasksFromFiles(files, (p) => areaOf(p) === 'archive' && p.toLowerCase().endsWith('.md'));

/** Project settings files (spec §8: parallel / sequential; §8.2 goal). */
export function metasFromFiles(files: LocalFile[]): Record<string, ProjectMeta> {
  const out: Record<string, ProjectMeta> = {};
  for (const f of files) {
    if (f.deleted || !f.path.endsWith(`/${PROJECT_META_FILE}`)) continue;
    const folder = f.path.slice(0, -(PROJECT_META_FILE.length + 1));
    const project = folder.replace(/^\/Projects\//i, '').replace(/^\//, '');
    out[project] = parseProjectMeta(f.content);
  }
  return out;
}

/** History logs by task id. */
/** Habits and their day logs. */
export function habitsFromFiles(files: LocalFile[]): { habits: Habit[]; logs: Map<string, DayLog> } {
  const f = files.find((x) => !x.deleted && x.path.toLowerCase() === HABITS_PATH.toLowerCase());
  const logs = new Map<string, DayLog>();
  for (const x of files)
    if (!x.deleted && isJournalPath(x.path)) {
      const l = parseJournal(x.path, x.content);
      logs.set(l.date, l);
    }
  return { habits: f ? parseHabits(f.content) : [], logs };
}

export function logsFromFiles(files: LocalFile[]): Map<string, HistoryEvent[]> {
  const out = new Map<string, HistoryEvent[]>();
  for (const f of files) if (!f.deleted && areaOf(f.path) === 'history') out.set(f.path.split('/').pop()!.replace(/\.jsonl$/i, ''), parseLog(f.content));
  return out;
}

/** The tasks this device reminds you about (Settings → Reminders). */
export function reminderTasks(files: LocalFile[], scope: 'all' | 'mine' | 'off', me: string): Task[] {
  if (scope === 'off') return [];
  const tasks = tasksFromFiles(files);
  if (scope === 'all') return tasks;
  const logs = logsFromFiles(files);
  return tasks.filter((t) => (logs.get(t.id) ?? []).some((e) => e.dev === me && (e.type === 'created' || (e.type === 'edited' && e.fields && ('reminder' in e.fields || 'timer' in e.fields)))));
}

export interface CaptureResult {
  capture: Capture;
  done: Promise<Task | null>;
}

interface TrashEntry {
  path: string; // where it is in the bin
  from: string; // where it was
  at: number;
  title: string;
}
const TRASH_INDEX = `/${TRASH}/_index.json`;

/** Same-page fallback for the Web Locks API, keyed like it. */
const pageLocks = new Map<string, Promise<unknown>>();

/**
 * Runs fn while holding the named lock. Web Locks reach every window, tab and copy of the app that
 * shares this database (a second Hacer.exe on Windows uses the same WebView2 profile); without them,
 * a queue on this page.
 */
export function withLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? (navigator as { locks?: { request?: (n: string, f: () => Promise<T>) => Promise<T> } }).locks : undefined;
  if (locks?.request) return locks.request(name, fn);
  const run = (pageLocks.get(name) ?? Promise.resolve()).then(fn, fn);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  pageLocks.set(name, tail);
  void tail.then(() => pageLocks.get(name) === tail && pageLocks.delete(name));
  return run;
}

export class TaskService {
  private active = 0;
  private queue: (() => void)[] = [];
  private inFlight = new Map<string, Promise<Task | null>>();
  private pausedUntil = 0;
  calendar: CalendarPort | null = null;

  constructor(
    private db: LocalDb,
    private getSettings: () => AppSettings,
    private onChange: () => void,
    private triageHere = true,
    private nameById: () => boolean = () => false,
  ) {
    // "Undo later": the main window records every file change it makes (see undoHistory).
    if (triageHere) {
      const files = recordingStore(db.files, db.kv);
      this.db = new Proxy(db, { get: (t, k) => (k === 'files' ? files : Reflect.get(t, k)) });
    }
  }

  /** Isolate the file changes made by a multi-select action, including moves and repeats. */
  async runBatch(tasks: Task[], apply: (service: TaskService, task: Task) => Promise<void>) {
    const { scoped, undo } = batchStore(this.db.files);
    const service = new TaskService({ ...this.db, files: scoped }, this.getSettings, this.onChange, false, this.nameById);
    service.calendar = this.calendar;
    for (const task of tasks) await apply(service, task);
    return async () => {
      const restored = await undo();
      if (restored) this.onChange();
      return restored;
    };
  }

  /** Undo any recorded action, even an old one. */
  async undoAction(id: string): Promise<{ ok: boolean; changedSince: number }> {
    return undoHistory.undo(id, (p, c) => this.writeRaw(p, c), (p) => this.readRaw(p));
  }

  hasAi(): boolean {
    const id = this.getSettings().ai.triageProvider;
    return !!id && keyVault.has(id) && this.getSettings().sorting !== 'offline-only' && !this.getSettings().strictPrivacy;
  }

  // ---------- capture & triage ----------

  async capture(raw: string, source: Source, opts: { nativeId?: string; project?: string; snackbar?: boolean; today?: boolean; due?: string | null; slot?: Slot } = {}): Promise<CaptureResult | null> {
    if (!raw.trim()) return null;
    const c: Capture = { id: newId(), raw: raw.trim(), source, project: opts.project ?? INBOX, createdAt: Date.now(), ...(opts.due !== undefined ? { due: opts.due } : {}), ...(opts.slot ? { slot: opts.slot } : {}) };
    const parsed = parseQuickAdd(c.raw);
    // "@garden" written as a category: it becomes a context chip on Today (once).
    const known = new Set(this.getSettings().contexts.map((x) => x.name.toLowerCase()));
    const fresh = [...new Set(parsed.contexts)].filter((n) => !known.has(n) && !CONTEXT_WORDS.includes(n));
    if (fresh.length) void import('./settings').then(({ settings }) => settings.update({ contexts: [...settings.get().contexts, ...fresh.map((n) => ({ name: n[0].toUpperCase() + n.slice(1), kind: 'list' as const, mutedProjects: [], mutedTags: [] }))] }));
    if (!parsed.due_date && !parsed.due_week && !parsed.someday && c.due === undefined && !c.slot) {
      // A repeating task starts on its first real day ("every 3rd Tuesday" isn't today), so it shows up
      // on the right day instead of sitting undated. Today counts unless its time has already passed.
      const now = new Date();
      const passed = !!parsed.time && parsed.time <= `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      const first = parsed.recurrence ? nextOccurrence(parsed.recurrence, null, passed ? now : addDays(now, -1)) : null;
      if (first) c.due = first;
      else if (opts.today) c.raw = `${c.raw} today`;
    }
    await this.db.captures.put(c, opts.nativeId);
    const snack = opts.snackbar ?? true;
    const key = `cap-${c.id}`;
    const done = this.triage(c).then(async (t) => {
      if (snack && t) {
        const when = t.due_date ? ` · ${dayAndWhen(dayLabel(t.due_date).toLowerCase(), t)}` : t.due_week ? ` · ${weekLabel(t.due_week)?.text ?? t.due_week}` : '';
        showSnackbar({ key, message: `Added: ${t.title}${when}`, action: { label: 'Undo', run: () => void this.remove(t.path, false) } });
      } else if (snack && (await this.waiting(c.id))) showSnackbar({ key, message: `Saved: ${parseQuickAdd(c.raw).title} · waiting for AI` });
      return t;
    });
    return { capture: c, done };
  }

  /** Still waiting to become a task (not yet triaged here or in another window, and not discarded). */
  private async waiting(id: string): Promise<boolean> {
    return (await this.db.captures.all()).some((c) => c.id === id);
  }

  /**
   * Each capture becomes one task. Triage can start from several places at once (the capture itself,
   * "retry waiting" on focus or a settings change, another window or a second copy of the app), so it
   * runs under a lock per capture and only if the capture is still waiting.
   */
  triage(c: Capture): Promise<Task | null> {
    if (!this.triageHere) return Promise.resolve(null);
    const existing = this.inFlight.get(c.id);
    if (existing) return existing;
    const p = withLock(`hacer-capture-${c.id}`, async () => ((await this.waiting(c.id)) ? this.runTriage(c) : null)).finally(() => this.inFlight.delete(c.id));
    this.inFlight.set(c.id, p);
    return p;
  }

  private async learned(): Promise<Learned> {
    return (await this.db.kv.get<Learned>('learned')) ?? {};
  }

  // ---------- learning from what happens (core/pace.ts) ----------

  /** The size this kind of task usually turns out to be, from the times you've recorded. */
  private async usualSize(title: string, category: string, estimate: number): Promise<Minutes | null> {
    if (!this.getSettings().learnTimes) return null;
    const files = await this.db.files.all();
    const pace = usualTime({ title, category, estimated_minutes: estimate as Minutes }, paceSamples([...tasksFromFiles(files), ...archivedFromFiles(files)], logsFromFiles(files)));
    // Only from the same or similar tasks: "you run over on admin" isn't a reason to change this one's size.
    return pace && pace.basis !== 'category' ? toSize(pace.minutes) : null;
  }

  /** Your answer to "how long did it take?". */
  async tookMinutes(id: string, minutes: number): Promise<void> {
    await this.appendHistory(id, { t: Date.now(), type: 'took', minutes });
    this.onChange();
  }

  /** Worth asking? Only when the time isn't known already and the answer would teach something. */
  private async askTook(t: Task): Promise<boolean> {
    const { askTook, learnTimes } = this.getSettings();
    if (!learnTimes || askTook === 'off' || t.tags.includes('event') || timeSpent(await this.log(t.id))) return false;
    if (askTook === 'always') return true;
    if (t.estimated_minutes < 15) return false;
    const key = `tookAsked-${todayStr()}`;
    const asked = (await this.db.kv.get<number>(key)) ?? 0;
    if (asked >= 3) return false;
    const files = await this.db.files.all();
    const pace = usualTime(t, paceSamples([...tasksFromFiles(files), ...archivedFromFiles(files)], logsFromFiles(files)));
    if (pace?.basis === 'same' && pace.n >= 3) return false;
    await this.db.kv.set(key, asked + 1);
    return true;
  }

  /** You've made up your mind about a task you kept putting off: start counting again. */
  async decided(id: string, note: string): Promise<void> {
    await this.appendHistory(id, { t: Date.now(), type: 'kept', note });
    this.onChange();
  }

  /** "Make it smaller": a first five-minute step, today. */
  async makeSmaller(path: string, firstStep: string): Promise<void> {
    const t = await this.get(path);
    if (!t || !firstStep.trim()) return;
    await this.update(path, { subtasks: [{ text: firstStep.trim(), done: false }, ...t.subtasks], due_date: todayStr() }, { skipTodayCheck: true });
    await this.decided(t.id, 'Made it smaller');
  }

  /** Accept a plan for the rest of today: move what can wait. One Undo for all of it. */
  async applyDayPlan(moves: { path: string; to: string }[], evening = false): Promise<void> {
    const before: { path: string; content: string; id: string }[] = [];
    for (const m of moves) {
      const raw = await this.readRaw(m.path);
      if (raw === null) continue;
      before.push({ path: m.path, content: raw, id: parseTaskFile(m.path, raw, newId).id });
      await this.update(m.path, { due_date: m.to }, { skipTodayCheck: true });
    }
    if (evening) await this.db.kv.set(`eveningDone-${todayStr()}`, true);
    showSnackbar({
      key: 'day-plan',
      message: before.length ? `Plan set · ${before.length} moved` : 'Plan set',
      ...(before.length ? { action: { label: 'Undo', run: () => void Promise.all(before.map((b) => this.writeRaw(b.path, b.content).then(() => this.appendHistory(b.id, { t: Date.now(), type: 'edited', note: UNDONE })))).then(() => (evening ? this.db.kv.del(`eveningDone-${todayStr()}`) : undefined)) } } : {}),
    });
  }

  /** Stage 1 → (AI first: Stage 2) → offline classifier. Only "AI first" mode leaves captures waiting. */
  private async runTriage(c: Capture): Promise<Task | null> {
    const parsed = parseQuickAdd(c.raw);
    const s = this.getSettings();
    const rule = stage1(c.raw);
    let result: TriageResult | null = rule;
    let via = rule ? 'rule' : 'offline';
    if (!result && s.sorting === 'ai-first' && !s.strictPrivacy) {
      if (!this.hasAi() || !isOnline()) return null;
      const fromLlm = await this.withSlot(() => this.llm(parsed.title));
      if (fromLlm === undefined) return null;
      if (fromLlm) {
        result = fromLlm;
        via = s.ai.triageProvider ?? 'ai';
      }
    }
    const guess = classifyOffline(parsed.title, await this.learned());
    const r = result ?? guess;
    const task = await this.createFromCapture(c, {
      estimated_minutes: parsed.minutes ?? (await this.usualSize(parsed.title, r.category, r.estimated_minutes)) ?? r.estimated_minutes,
      category: r.category,
      urgency_score: parsed.urgency ?? r.urgency_score,
      tags: [...new Set([...parsed.tags, ...r.tags])],
      energy_level: parsed.energy ?? r.energy_level ?? guess.energy_level,
    }, via, guess.event);
    if (task && !rule && s.sorting === 'offline-first' && this.hasAi()) void this.refine(task.id);
    return task;
  }

  /** Stage 2 refines an offline guess, unless you've edited the task since. Retried when back online. */
  async refine(id: string): Promise<void> {
    const queue = new Set((await this.db.kv.get<string[]>('refine')) ?? []);
    queue.add(id);
    await this.db.kv.set('refine', [...queue]);
    if (!this.hasAi() || !isOnline()) return;
    const t = await this.byId(id);
    if (!t) return void (await this.dropRefine(id));
    const log = await this.log(id);
    if (log.some((e) => e.type === 'edited')) return void (await this.dropRefine(id));
    const r = await this.withSlot(() => this.llm(t.title));
    if (r === undefined) return; // try again later
    await this.dropRefine(id);
    if (!r) return;
    const parsed = parseQuickAdd(t.title);
    await this.update(t.path, {
      estimated_minutes: parsed.minutes ?? (await this.usualSize(t.title, r.category, r.estimated_minutes)) ?? r.estimated_minutes,
      category: r.category,
      urgency_score: r.urgency_score,
      tags: [...new Set([...t.tags, ...r.tags])],
      ...(t.duration ? { duration: t.duration } : {}),
      energy_level: r.energy_level ?? t.energy_level,
    }, { skipTodayCheck: true, history: { type: 'triaged', via: this.getSettings().ai.triageProvider ?? 'ai' } });
    if (r.recurrence && !t.recurrence) await this.suggestRepeat(t, r.recurrence, 'ai');
  }

  private async dropRefine(id: string) {
    const q = ((await this.db.kv.get<string[]>('refine')) ?? []).filter((x) => x !== id);
    await this.db.kv.set('refine', q);
  }

  /** Returns a result, null (model gave nothing usable) or undefined (try later). Protected for tests. */
  protected async llm(text: string): Promise<TriageResult | null | undefined> {
    for (;;) {
      const wait = this.pausedUntil - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      try {
        const s = this.getSettings();
        return await triageWithLlm(text, s.ai, s.categories);
      } catch (e) {
        if (e instanceof AiRateLimitError) {
          this.pausedUntil = Date.now() + e.retryAfterMs;
          continue;
        }
        if (e instanceof AiAuthError) {
          showSnackbar({ key: 'ai-auth', message: 'Your AI key was rejected. Check it in Settings.' });
          return undefined;
        }
        if (e instanceof AiUnavailableError || e instanceof AiNotConfiguredError) return undefined;
        throw e;
      }
    }
  }

  async triageManually(c: Capture, minutes: Minutes, category: Category): Promise<Task | null> {
    const parsed = parseQuickAdd(c.raw);
    // Waits for an AI triage of the same capture that's still running, then does nothing if it made the task.
    return withLock(`hacer-capture-${c.id}`, async () => ((await this.waiting(c.id)) ? this.createFromCapture(c, { estimated_minutes: minutes, category, urgency_score: parsed.urgency ?? 3, tags: parsed.tags }, 'manual', false) : null));
  }

  private async taken(): Promise<Set<string>> {
    return new Set((await this.db.files.all()).filter((f) => !f.deleted).map((f) => f.path.toLowerCase()));
  }

  private async createFromCapture(c: Capture, triage: TriageResult, via: string, offlineEvent: boolean): Promise<Task | null> {
    // Discarded while the AI was thinking: make nothing.
    if (!(await this.waiting(c.id))) return null;
    const parsed = parseQuickAdd(c.raw);
    // A slot tapped in the calendar fills in the day and time, unless the words say otherwise.
    const slot = c.slot && !parsed.due_date && !parsed.due_week && !parsed.time && !parsed.part && !parsed.someday ? c.slot : null;
    const exact = parsed.duration ?? (parsed.minutes ? null : (slot?.minutes ?? null));
    if (exact) triage = { ...triage, estimated_minutes: roundMinutes(exact) };
    const project = parsed.someday ? INCUBATOR : await this.resolveProject(parsed.project ?? c.project);
    const built = buildTask(parsed.title, triage, { project, taken: await this.taken(), source: c.source, nameById: this.nameById() });
    if (!built) {
      await this.db.captures.remove(c.id);
      return null;
    }
    const t = built.task;
    // A time with no date means today ("call Sam at 3pm"); a repeat with no date starts at its first day
    // unless it is a flexible weekly task (due_week without due_date).
    let due = c.due !== undefined ? c.due : slot ? slot.date : (parsed.due_date ?? (parsed.time ? todayStr() : null));
    if (!due && !parsed.due_week && parsed.recurrence) due = firstOn(parsed.recurrence, new Date());
    const event = !parsed.subjectDate && (looksLikeEvent(c.raw, { time: parsed.time, due_date: due, part: parsed.part, fromNow: parsed.fromNow }) || (offlineEvent && !!due && !!parsed.time && !((parsed.part || parsed.fromNow) && (isArranging(c.raw) || isDeadlinePart(parsed.part)))));
    // "Before bed" keeps its part of the day; "drinks with Sam tonight" needs a time for the calendar.
    const part = due && !event ? parsed.part : null;
    t.due_date = slot || event || part || parsed.fromNow || parsed.someday ? due : await this.fitToday(due, t.title);
    t.start_date = parsed.someday ? null : parsed.start_date;
    t.due_week = t.due_date || parsed.someday ? null : parsed.due_week;
    t.due_time = part ? null : (parsed.time ?? slot?.time ?? null);
    if (exact && exact !== t.estimated_minutes) t.duration = exact;
    if (parsed.timer || (slot && slot.timer)) t.timer = true;
    t.due_part = part;
    t.recurrence = parsed.recurrence;
    t.reminder = parsed.reminder;
    t.energy_level = triage.energy_level ?? null;
    if (parsed.starred) t.tags = [...new Set([...t.tags, IMPORTANT_TAG])];
    if (c.source === 'share' || c.source === 'drop') t.notes = c.raw !== parsed.title ? c.raw : t.notes;
    const top = (await this.allTasks()).filter((x) => x.project === t.project && x.rank).sort((a, b) => (a.rank! < b.rank! ? -1 : 1))[0];
    if (top) t.rank = keyAbove(top.rank);
    const mode = this.getSettings().calendarMode;
    if (event && mode !== 'off') t.tags = [...new Set([...t.tags, EVENT_TAG])];
    await this.writeTask(t, { type: 'created', via: c.source });
    await this.appendHistory(t.id, { t: Date.now(), type: 'triaged', via });
    await this.db.captures.remove(c.id);
    await this.appendToSequence(t.project, t.id);
    if (event && mode === 'auto') void this.addToCalendar(t.path, true);
    else if (event && mode === 'ask') await cardStore.add({ kind: 'event', id: `ev-${t.id}`, path: t.path, taskId: t.id, title: t.title, when: `${t.due_date}${t.due_time ? ` ${t.due_time}` : ''}` });
    // "Plan food for tomorrow": could be today or tomorrow. Ask once, with the guess already applied.
    const { looksLikeMilestone } = await import('../core');
    if (t.due_date && looksLikeMilestone(t.title, t.due_date)) await cardStore.add({ kind: 'countdown', id: `cd-${t.id}`, path: t.path, taskId: t.id, title: t.title, date: t.due_date });
    // 2-minute rule: the quickest kind of capture, typed in the app, offers "do it now".
    if (this.getSettings().quickDo && c.source === 'typed' && t.estimated_minutes <= 5 && /^\s*(send|reply|pay|text|email|forward|confirm|sign|check|book|order|rsvp|ring|call)\b/i.test(t.title)) await cardStore.add({ kind: 'quickdo', id: `qd-${t.id}`, path: t.path, taskId: t.id, title: t.title });
    if (parsed.ambiguous && c.due === undefined) await cardStore.add({ kind: 'when', id: `when-${t.id}`, path: t.path, taskId: t.id, title: t.title, options: parsed.ambiguous });
    if (!t.recurrence) {
      const rec = suggestRec(t.title, (await this.db.kv.get<Record<string, string | null>>('repeatAnswers')) ?? {});
      if (rec) await this.suggestRepeat(t, rec, 'words');
    }
    return t;
  }

  // ---------- calendar (§4) ----------

  /** Writes the event to the chosen calendar. `auto` shows "Added to … · Undo" instead of asking. */
  async addToCalendar(path: string, auto = false): Promise<boolean> {
    let t = await this.get(path);
    if (!t) return false;
    if (!t.tags.includes(EVENT_TAG) || !t.due_date) t = (await this.update(path, { tags: [...new Set([...t.tags, EVENT_TAG])], due_date: t.due_date ?? todayStr() }, { skipTodayCheck: true })) ?? t;
    if (!this.calendar) return false;
    try {
      const ref = await this.calendar.upsert(t);
      if (ref && ref !== t.calendar_event) await this.update(t.path, { calendar_event: ref }, { skipTodayCheck: true, history: { type: 'calendar', note: `Added to ${this.calendar.label()}` } });
      await cardStore.remove(`ev-${t.id}`);
      if (auto && ref) await cardStore.add({ kind: 'event', id: `ev-${t.id}`, path: t.path, taskId: t.id, title: t.title, when: `${t.due_date}${t.due_time ? ` ${t.due_time}` : ''}`, auto: true, added: this.calendar.label() });
      return !!ref;
    } catch (e) {
      showSnackbar({ key: `cal-${t.id}`, message: `Couldn’t add to your calendar: ${(e as Error).message || 'unknown error'}` });
      return false;
    }
  }

  /** D32: remind on arriving at a place (null stops it), as “Remind me when I’m here” does. */
  async setPlace(path: string, place: Chip | null): Promise<Task | null> {
    const t = await this.get(path);
    if (!t) return null;
    const chips = [...(t.chips ?? []).filter((c) => c.type !== 'place'), ...(place ? [place] : [])];
    const tags = place ? [...new Set([...t.tags, 'remind-here'])] : t.tags.filter((x) => x !== 'remind-here');
    return this.update(path, { chips, tags }, { skipTodayCheck: true });
  }

  /** Assistant Undo: take back an event it added, without learning "not an event" from it. */
  async dropCalendarEvent(path: string): Promise<void> {
    const t = await this.get(path);
    if (t?.calendar_event && this.calendar) await this.calendar.remove(t.calendar_event).catch(() => {});
  }

  async removeFromCalendar(path: string): Promise<void> {
    const t = await this.get(path);
    if (!t) return;
    if (t.calendar_event && this.calendar) await this.calendar.remove(t.calendar_event).catch(() => {});
    await this.update(path, { calendar_event: null, tags: t.tags.filter((x) => x !== EVENT_TAG) }, { skipTodayCheck: true, history: { type: 'calendar', note: 'Removed from calendar' } });
    const learned = learn(await this.learned(), t.title, { notEvent: true });
    await this.db.kv.set('learned', learned);
  }

  /** Keeps the calendar event in step when a task's date, time or title changes, or it's deleted. */
  private async syncCalendar(before: Task, after: Task | null): Promise<void> {
    if (!this.calendar || !before.calendar_event) return;
    if (!after || after.status === 'done' && !after.recurrence) {
      if (!after) await this.calendar.remove(before.calendar_event).catch(() => {});
      return;
    }
    if (before.title !== after.title || before.due_date !== after.due_date || before.due_time !== after.due_time || before.estimated_minutes !== after.estimated_minutes || before.duration !== after.duration)
      await this.calendar.upsert(after).catch(() => {});
  }

  // ---------- repeats (A21) ----------

  private async suggestRepeat(t: Task, rec: string, reason: 'words' | 'ai' | 'history') {
    await cardStore.add({ kind: 'repeat', id: `rep-${t.id}`, path: t.path, taskId: t.id, title: t.title, rec, reason });
  }

  async answerRepeat(path: string, rec: string | null, title: string): Promise<void> {
    const answers = (await this.db.kv.get<Record<string, string | null>>('repeatAnswers')) ?? {};
    const { titleKey } = await import('../core');
    answers[titleKey(title)] = rec;
    await this.db.kv.set('repeatAnswers', answers);
    if (rec) {
      const t = await this.get(path);
      if (t) await this.update(path, { recurrence: rec, due_date: t.due_date ?? firstOn(rec, new Date()) }, { skipTodayCheck: true });
    }
  }

  // ---------- Today + focus limit ----------

  async allTasks(): Promise<Task[]> {
    return tasksFromFiles(await this.db.files.all());
  }

  private async fitToday(due: string | null, title: string, except?: string): Promise<string | null> {
    if (!due || due > todayStr()) return due;
    const limit = this.getSettings().focusLimit;
    if (todayHasRoom(await this.allTasks(), limit, new Date(), except)) return due;
    showSnackbar({ key: `full-${title}`, message: `Today is full (${limit}). “${title}” went to the backlog.` });
    return null;
  }

  async addToToday(path: string): Promise<boolean> {
    const t = await this.get(path);
    if (!t) return false;
    const today = todayStr();
    await this.update(path, { due_date: today, ...(t.start_date && t.start_date > today ? { start_date: null } : {}) }, { skipTodayCheck: true, history: { type: 'today' } });
    return true;
  }

  /** "→ not today": hidden from suggestions until tomorrow. */
  async skipToday(path: string): Promise<void> {
    const k = `skip-${todayStr()}`;
    const list = (await this.db.kv.get<string[]>(k)) ?? [];
    await this.db.kv.set(k, [...new Set([...list, path])]);
    this.onChange();
  }
  async skippedToday(): Promise<Set<string>> {
    return new Set((await this.db.kv.get<string[]>(`skip-${todayStr()}`)) ?? []);
  }

  /** Evening roll-over: one tap for all. */
  async rollover(paths: string[], to: 'tomorrow' | 'backlog' | 'keep', d = new Date()): Promise<void> {
    if (to === 'keep') return;
    const tomorrow = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
    const due = to === 'tomorrow' ? `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}` : null;
    for (const p of paths) await this.update(p, { due_date: due }, { skipTodayCheck: true });
  }

  // ---------- projects ----------

  async projectMeta(project: string): Promise<ProjectMeta> {
    const f = await this.db.files.get(metaPath(project));
    return f && !f.deleted ? parseProjectMeta(f.content) : { ...DEFAULT_META };
  }

  async writeMeta(project: string, meta: ProjectMeta): Promise<void> {
    const path = metaPath(project);
    const prev = await this.db.files.get(path);
    await this.db.files.put({ path, content: serializeProjectMeta(meta), rev: prev?.rev ?? null, base: prev?.base, syncedAt: prev?.syncedAt, dirty: true, deleted: false, mtime: Date.now() });
    this.onChange();
  }

  /** The project a typed name means, if you have it (see matchProject). */
  private async resolveProject(name: string): Promise<string> {
    const clean = cleanProject(name);
    if (clean.toLowerCase() === INBOX.toLowerCase()) return INBOX;
    const files = await this.db.files.all();
    return matchProject(clean, [...new Set(files.filter((f) => !f.deleted && ['project', 'legacy'].includes(areaOf(f.path))).map((f) => projectOf(f.path)))]);
  }

  async createProject(name: string): Promise<string> {
    const p = await this.resolveProject(name);
    if (!(await this.db.files.get(metaPath(p)))) await this.writeMeta(p, { ...DEFAULT_META });
    return p;
  }

  async setProjectFlow(project: string, flow: ProjectFlow): Promise<void> {
    const meta = await this.projectMeta(project);
    const ids = (await this.allTasks()).filter((t) => t.project === project).sort(byCreation).map((t) => t.id);
    const order = flow === 'sequential' ? [...meta.order.filter((i) => ids.includes(i)), ...ids.filter((i) => !meta.order.includes(i))] : meta.order;
    await this.writeMeta(project, { ...meta, flow, order });
  }

  async moveInSequence(project: string, id: string, delta: -1 | 1): Promise<void> {
    const meta = await this.projectMeta(project);
    const ids = (await this.allTasks()).filter((t) => t.project === project).sort(byCreation).map((t) => t.id);
    await this.writeMeta(project, moveInOrder(meta, ids, id, delta));
  }

  private async appendToSequence(project: string, id: string): Promise<void> {
    const meta = await this.projectMeta(project);
    if (meta.flow === 'sequential' && !meta.order.includes(id)) await this.writeMeta(project, { ...meta, order: [...meta.order, id] });
  }

  /** §8.2: completed project folder → /_Archive/. */
  async archiveProject(project: string): Promise<void> {
    const folder = folderFor(project);
    const files = await this.db.files.all();
    // Archived one with this name before: a folder of its own, so the two don't mix.
    const used = new Set(files.filter((f) => !f.deleted).map((f) => f.path.toLowerCase()));
    let to = `/_Archive/${project}`;
    for (let n = 2; used.has(`${to}/${PROJECT_META_FILE}`.toLowerCase()); n++) to = `/_Archive/${project} (${n})`;
    for (const f of files) {
      if (f.deleted || !f.path.toLowerCase().startsWith(folder.toLowerCase() + '/')) continue;
      await this.moveFile(f.path, `${to}${f.path.slice(folder.length)}`);
    }
  }

  // ---------- long-term goals ----------

  /** Read, change and save a project's goal in one go, so quick taps never undo each other. */
  async changeGoal(project: string, change: (g: Goal) => Goal): Promise<Goal | null> {
    const path = goalPath(project);
    return withLock(`hacer-goal-${path.toLowerCase()}`, async () => {
      const raw = await this.readRaw(path);
      if (raw !== null && isTaskContent(raw)) return null; // a task that happens to have this file name
      const old = raw === null ? null : parseGoal(raw);
      const next = change(old ?? newGoal({ started: todayStr() }));
      if (next !== old) await this.writeFile(path, serializeGoal(next));
      return next;
    });
  }

  /** A project with a goal. Uses a project you already have (any capitals); null if that one has a goal, or the name can't be used. */
  async createGoal(name: string, goal: Goal, by: string | null): Promise<string | null> {
    if (!/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(name)) return null;
    const files = (await this.db.files.all()).filter((f) => !f.deleted && ['project', 'legacy'].includes(areaOf(f.path)));
    // "Work/Launch" can be a project you have; a new goal called "Gym/swim" is one name, not a folder in a folder.
    const have = await this.resolveProject(name);
    const project = files.some((f) => projectOf(f.path) === have) ? have : await this.resolveProject(fileStem(name, 40));
    if (!isProjectFolderName(project.split('/')[0])) return null;
    if (files.some((f) => f.path.toLowerCase() === goalPath(project).toLowerCase())) return null;
    await this.createProject(project);
    if (by) await this.writeMeta(project, { ...(await this.projectMeta(project)), goal_date: by });
    await this.changeGoal(project, () => ({ ...goal, started: goal.started ?? todayStr() }));
    return project;
  }

  /** The goal goes; the project, its tasks and its notes stay. */
  async removeGoal(project: string): Promise<void> {
    const path = goalPath(project);
    const raw = await this.readRaw(path);
    if (raw === null) return;
    await this.markDeleted(path);
    showSnackbar({ key: `goal-${path}`, message: `Goal removed: ${project}`, action: { label: 'Undo', run: () => void this.writeRaw(path, raw) } });
  }

  // ---------- templates (A12.4) ----------

  async templateNames(): Promise<string[]> {
    const { templateNames } = await import('../core');
    return templateNames((await this.db.files.all()).filter((f) => !f.deleted).map((f) => f.path));
  }

  async newProjectFromTemplate(template: string, name: string, start: string): Promise<string> {
    const files = (await this.db.files.all()).filter((f) => !f.deleted && f.path.toLowerCase().startsWith(`/${TEMPLATES.toLowerCase()}/${template.toLowerCase()}/`));
    const { tasks, meta } = instantiateTemplate(files, start);
    const project = await this.createProject(name);
    const taken = await this.taken();
    for (const t of tasks) {
      const path = uniquePath(project, this.nameById() ? t.id : t.title, taken);
      taken.add(path.toLowerCase());
      await this.writeTask({ ...t, path, project }, { type: 'created', via: `template ${template}` });
    }
    if (meta) {
      const m = parseProjectMeta(meta);
      await this.writeMeta(project, { ...m, order: [] });
    }
    return project;
  }

  async saveAsTemplate(project: string, template: string): Promise<void> {
    const tasks = (await this.allTasks()).filter((t) => t.project === project);
    const folder = `/${TEMPLATES}/${fileStem(template, 40)}`;
    for (const f of templateFromTasks(tasks)) {
      const path = `${folder}/${fileStem(f.name)}.md`;
      const prev = await this.db.files.get(path);
      await this.db.files.put({ path, content: f.content, rev: prev?.rev ?? null, base: prev?.base, syncedAt: prev?.syncedAt, dirty: true, deleted: false, mtime: Date.now() });
    }
    const meta = await this.projectMeta(project);
    await this.db.files.put({ path: `${folder}/${PROJECT_META_FILE}`, content: serializeProjectMeta({ ...meta, order: [] }), rev: null, dirty: true, deleted: false, mtime: Date.now() });
    this.onChange();
  }

  // ---------- AI breakdown (spec §7) ----------

  async breakdown(path: string): Promise<SubTask[] | null> {
    const t = await this.get(path);
    if (!t) return null;
    if (!this.hasAi()) {
      showSnackbar({ key: 'breakdown', message: 'Add an AI key in Settings to break tasks down.' });
      return null;
    }
    try {
      const steps = await breakdownWithLlm(t.title, t.notes, this.getSettings().ai);
      const subtasks = [...t.subtasks, ...steps.map((text) => ({ text, done: false }))];
      await this.update(path, { subtasks });
      return subtasks;
    } catch (e) {
      showSnackbar({ key: 'breakdown', message: e instanceof AiAuthError ? 'Your AI key was rejected. Check it in Settings.' : 'Couldn’t break it down right now. Try again in a moment.' });
      return null;
    }
  }

  async retryWaiting(): Promise<void> {
    const waiting = await this.db.captures.all();
    await Promise.all(waiting.map((c) => this.triage(c)));
    for (const id of (await this.db.kv.get<string[]>('refine')) ?? []) void this.refine(id);
  }

  async discardCapture(id: string): Promise<void> {
    await this.db.captures.remove(id);
  }

  private withSlot<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const run = () => {
        this.active++;
        fn()
          .then(resolve, reject)
          .finally(() => {
            this.active--;
            this.queue.shift()?.();
          });
      };
      if (this.active < CONCURRENCY) run();
      else this.queue.push(run);
    });
  }

  // ---------- history (§7.2) ----------

  async appendHistory(id: string, e: HistoryEvent): Promise<void> {
    const path = historyPath(id);
    const event = { ...e, dev: this.getSettings().deviceId };
    await this.db.files.modify(path, (prev) => ({
      ...prev, path, rev: prev?.rev ?? null, dirty: true, deleted: false, mtime: Date.now(),
      content: appendLine(prev && !prev.deleted ? prev.content : '', event),
    }));
  }

  async log(id: string): Promise<HistoryEvent[]> {
    const f = await this.db.files.get(historyPath(id));
    return f && !f.deleted ? parseLog(f.content) : [];
  }

  // ---------- file edits ----------

  /**
   * Writes a task file. A new task never replaces another task's file: when two tasks with the same
   * title are made at the same moment, both picked the same free name, and the second wrote over the
   * first. New files are now named and written one at a time, and a taken name gets the next free one
   * (the caller's task is updated to the final path).
   */
  private async writeTask(t: Task, history?: Omit<HistoryEvent, 't'>): Promise<string> {
    if (history?.type !== 'created') return this.putTask(t, history);
    return withLock('hacer-new-task-file', async () => {
      const there = await this.db.files.get(t.path);
      if (there && !there.deleted && (!isTaskContent(there.content) || parseTaskFile(there.path, there.content, newId).id !== t.id)) {
        t.path = uniquePath(t.project, this.nameById() ? t.id : t.title, await this.taken());
      }
      return this.putTask(t, history);
    });
  }

  private async putTask(t: Task, history?: Omit<HistoryEvent, 't'>): Promise<string> {
    const open = await this.openIds();
    const saved = { ...t, pipeline_state: derivePipeline(t, open) };
    const content = serializeTask(saved);
    await this.db.files.modify(t.path, (prev) => ({
      ...prev, path: t.path, rev: prev?.rev ?? null, content, dirty: true, deleted: false, mtime: Date.now(),
    }));
    await this.afterWrite(saved, history);
    return content;
  }

  private async openIds(): Promise<Set<string>> {
    return new Set(tasksFromFiles(await this.db.files.all()).filter((x) => x.status !== 'done').map((x) => x.id));
  }

  private async afterWrite(t: Task, history?: Omit<HistoryEvent, 't'>): Promise<void> {
    const last = (await this.db.kv.get<Record<string, PipelineState>>('pipelineWritten')) ?? {};
    last[t.id] = t.pipeline_state!;
    await this.db.kv.set('pipelineWritten', last);
    if (history) await this.appendHistory(t.id, { t: Date.now(), ...history });
    this.onChange();
  }

  async get(path: string): Promise<Task | null> {
    const f = await this.db.files.get(path);
    return f && !f.deleted && isTaskContent(f.content) ? parseTaskFile(f.path, f.content, newId) : null;
  }

  async byId(id: string): Promise<Task | null> {
    const files = await this.db.files.all();
    for (const f of files) if (!f.deleted && f.path.endsWith('.md') && f.content.includes(`id: ${id}`)) {
      const t = parseTaskFile(f.path, f.content, newId);
      if (t.id === id) return t;
    }
    return null;
  }

  /** Rewrite the YAML (and body). Changing project moves the file to that folder. */
  async update(path: string, patch: TaskPatch, opts: { skipTodayCheck?: boolean; history?: Omit<HistoryEvent, 't'> | false } = {}): Promise<Task | null> {
    const t = await this.get(path);
    if (!t) return null;
    if (patch.due_date && patch.due_week === undefined) patch = { ...patch, due_week: null };
    else if (patch.due_week && patch.due_date === undefined) patch = { ...patch, due_date: null, due_time: null };
    // A time replaces a part of the day and the other way round; neither means much without a day.
    if (patch.due_part) patch = { ...patch, due_time: null };
    else if (patch.due_time || patch.due_date === null) patch = { ...patch, due_part: null };
    // An exact length keeps its nearest size beside it; picking a size drops the exact one.
    if (patch.duration) {
      const size = roundMinutes(patch.duration);
      patch = { ...patch, estimated_minutes: size, duration: patch.duration === size ? null : patch.duration };
    } else if (patch.estimated_minutes !== undefined) patch = { ...patch, duration: null };
    const part = patch.due_part !== undefined ? patch.due_part : t.due_part;
    if (!opts.skipTodayCheck && !part && patch.due_date !== undefined && patch.due_date !== t.due_date) patch = { ...patch, due_date: await this.fitToday(patch.due_date, t.title, path) };
    let next: Task = { ...t, ...patch, tags: patch.tags ?? t.tags, subtasks: patch.subtasks ?? t.subtasks };
    const project = patch.project !== undefined ? await this.resolveProject(patch.project) : t.project;
    if (project !== t.project) {
      const taken = await this.taken();
      next.path = uniquePath(project, this.nameById() ? next.id : next.title, taken);
      next.project = project;
      await this.markDeleted(path);
    }
    const fields = diffTask(t, next);
    const history = opts.history === false ? undefined : (opts.history ?? (project !== t.project ? { type: 'moved' as const, from: t.project, to: project } : Object.keys(fields).length ? { type: 'edited' as const, fields } : undefined));
    if (project !== t.project) await this.writeTask(next, history);
    else {
      // A sync, a tick, or another field edit may have landed while we were
      // waiting. Apply only this patch to the current version in one transaction.
      const open = await this.openIds();
      let written = false;
      await this.db.files.modify(path, (file) => {
        if (!file || file.deleted || !isTaskContent(file.content)) return;
        const current = parseTaskFile(path, file.content, () => t.id);
        if (current.id !== t.id) return;
        next = { ...current, ...patch, project, tags: patch.tags ?? current.tags, subtasks: patch.subtasks ?? current.subtasks };
        next.pipeline_state = derivePipeline(next, open);
        written = true;
        return { ...file, content: serializeTask(next), dirty: true, mtime: Date.now() };
      });
      if (!written) return null;
      await this.afterWrite(next, history);
    }
    // Learn from hand edits (§3.2).
    if (!opts.history && (patch.estimated_minutes !== undefined && patch.estimated_minutes !== t.estimated_minutes || patch.category !== undefined && patch.category !== t.category || patch.energy_level !== undefined && patch.energy_level !== t.energy_level)) {
      const value: Partial<Learned[string]> = {};
      if (patch.estimated_minutes !== undefined) value.minutes = patch.estimated_minutes;
      if (patch.category !== undefined) value.category = patch.category;
      if (patch.energy_level) value.energy = patch.energy_level;
      await this.db.kv.set('learned', learn(await this.learned(), t.title, value));
    }
    void this.syncCalendar(t, next);
    return next;
  }

  /** Strip a @context tag from all open tasks (returns prior raw contents for Undo). */
  async stripContextTag(name: string): Promise<{ restore: { path: string; content: string }[]; count: number }> {
    const tag = contextTag(name).toLowerCase();
    const tasks = (await this.allTasks()).filter((t) => t.status !== 'done' && t.tags.some((g) => g.toLowerCase() === tag));
    const restore: { path: string; content: string }[] = [];
    for (const t of tasks) {
      const raw = await this.readRaw(t.path);
      if (raw !== null) restore.push({ path: t.path, content: raw });
      await this.update(t.path, { tags: t.tags.filter((g) => g.toLowerCase() !== tag) }, { skipTodayCheck: true, history: { type: 'edited', note: `Removed ${tag}` } });
    }
    return { restore, count: tasks.length };
  }

  /** Reassign open tasks from a removed category to a fallback category (returns prior raw contents for Undo). */
  async reassignCategory(oldName: string, fallback: string): Promise<{ restore: { path: string; content: string }[]; count: number }> {
    const low = oldName.toLowerCase();
    const tasks = (await this.allTasks()).filter((t) => t.status !== 'done' && t.category.toLowerCase() === low);
    const restore: { path: string; content: string }[] = [];
    for (const t of tasks) {
      const raw = await this.readRaw(t.path);
      if (raw !== null) restore.push({ path: t.path, content: raw });
      await this.update(t.path, { category: fallback }, { skipTodayCheck: true, history: { type: 'edited', note: `Category ${oldName} removed` } });
    }
    return { restore, count: tasks.length };
  }

  /** Done/undone. Done sets completed_at and, for repeating tasks, writes the next copy (A12.2). */
  /** Extracts the linked task title from a promoted step like "[[Wash whites]]" (ignoring trailing @who ⏳). */
  linkedStepTitle(text: string): string | null {
    const m = /^\[\[(.+?)\]\](?:\s+@\S+)?(?:\s*⏳)?$/.exec(text.trim());
    return m ? m[1].trim() : null;
  }

  async setStatus(
    path: string,
    status: Status,
    undo = true,
    opts: { completeSubtasks?: boolean; fromLinkedStep?: boolean } = {},
  ): Promise<Task | null> {
    const t = await this.get(path);
    if (!t || t.status === status) return t;
    const all = await this.allTasks();
    if (status === 'done' && blockedPaths(all).has(path)) {
      showSnackbar({ key: `blocked-${t.id}`, message: `“${t.title}” waits for another task first.` });
      return t;
    }
    const done = status === 'done';
    const remaining = t.subtasks.filter((s) => !s.done).length;
    if (done && remaining > 0 && !opts.completeSubtasks) {
      showSnackbar({
        key: `steps-${t.id}`,
        message: `Finish the ${remaining} remaining step${remaining === 1 ? '' : 's'} on “${t.title}” first`,
        action: {
          label: 'Complete all & finish',
          run: () => void this.setStatus(path, 'done', undo, { completeSubtasks: true }),
        },
      });
      return t;
    }

    const patch: TaskPatch = { status, completed_at: done ? new Date().toISOString() : null };
    const prevSubtasks = t.subtasks;
    if (done && remaining > 0 && opts.completeSubtasks) {
      patch.subtasks = t.subtasks.map((s) => ({ ...s, done: true, text: s.text.replace(/\s*⏳$/, '') }));
    }

    const next = await this.update(path, patch, {
      skipTodayCheck: true,
      history: { type: done ? 'completed' : t.status === 'done' ? 'reopened' : 'status', from: t.status, to: status },
    });

    if (!next) return null;

    // If we auto-completed all subtasks, also complete any linked [[Title]] child tasks.
    if (done && remaining > 0 && opts.completeSubtasks) {
      for (const s of prevSubtasks) {
        if (s.done) continue;
        const linked = this.linkedStepTitle(s.text);
        if (!linked) continue;
        const child = all.find((x) => x.path !== path && x.title.toLowerCase() === linked.toLowerCase() && x.status !== 'done');
        if (child) await this.setStatus(child.path, 'done', false, { completeSubtasks: true, fromLinkedStep: true });
      }
    }

    // Bidirectional sync: if this task is a linked [[step]] inside a parent task, keep that step in sync.
    if (!opts.fromLinkedStep && (status === 'done' || status === 'todo')) {
      const titleLower = t.title.toLowerCase();
      for (const parent of all) {
        if (parent.path === path || !parent.subtasks.length) continue;
        const idx = parent.subtasks.findIndex((s) => this.linkedStepTitle(s.text)?.toLowerCase() === titleLower);
        if (idx < 0 || parent.subtasks[idx].done === done) continue;
        const updatedSteps = parent.subtasks.map((s, i) => (i === idx ? { ...s, done, text: done ? s.text.replace(/\s*⏳$/, '') : s.text } : s));
        await this.update(parent.path, { subtasks: updatedSteps }, { skipTodayCheck: true });
        if (done && parent.status !== 'done' && updatedSteps.every((s) => s.done)) {
          await this.setStatus(parent.path, 'done', true);
        } else if (!done && parent.status === 'done') {
          await this.setStatus(parent.path, 'todo', false);
        }
      }
    }

    let copyPath: string | null = null;
    let copyContent: string | null = null;
    if (done && t.recurrence) {
      const flexibleNextWeek = !t.due_date && t.due_week ? nextWeekOccurrence(t.recurrence, t.due_week, new Date()) : null;
      if (flexibleNextWeek) {
        const id = instanceId(t.id, flexibleNextWeek);
        if (!(await this.byId(id))) {
          const folder = folderFor(t.project);
          const stem = this.nameById() ? id : `${fileStem(t.title.replace(/\s*\((?:\d{4}-\d{2}-\d{2}|\d{4}-W\d{2})\)$/, ''))} (${flexibleNextWeek})`;
          const taken = await this.taken();
          copyPath = `${folder}/${stem}.md`;
          for (let n = 2; taken.has(copyPath.toLowerCase()); n++) copyPath = `${folder}/${stem} ${n}.md`;
          const copy: Task = { ...t, id, path: copyPath, status: 'todo', calendar_event: null, due_date: null, due_week: flexibleNextWeek, due_time: null, due_part: null, completed_at: null, reminder: null, subtasks: t.subtasks.map((s) => ({ ...s, done: false })) };
          copyContent = await this.writeTask(copy, { type: 'created', via: 'recurrence' });
          copyPath = copy.path;
        }
      } else {
        const nextDue = nextOccurrence(t.recurrence, t.due_date, new Date());
        if (nextDue) {
          const id = instanceId(t.id, nextDue);
          if (!(await this.byId(id))) {
            const folder = folderFor(t.project);
            const stem = this.nameById() ? id : `${fileStem(t.title.replace(/\s*\((?:\d{4}-\d{2}-\d{2}|\d{4}-W\d{2})\)$/, ''))} (${nextDue})`;
            const taken = await this.taken();
            copyPath = `${folder}/${stem}.md`;
            for (let n = 2; taken.has(copyPath.toLowerCase()); n++) copyPath = `${folder}/${stem} ${n}.md`;
            let reminder = t.reminder ?? null;
            if (reminder && /^\d{4}-\d{2}-\d{2}T/.test(reminder) && t.due_date) {
              // Preserve the local clock time across daylight-saving changes.
              const r = new Date(reminder);
              r.setDate(r.getDate() + daysBetween(parseYmd(t.due_date), parseYmd(nextDue)));
              if (Number.isFinite(r.getTime())) reminder = absReminder(r);
            }
            const copy: Task = { ...t, id, path: copyPath, status: 'todo', calendar_event: null, due_date: nextDue, due_week: null, completed_at: null, reminder, subtasks: t.subtasks.map((s) => ({ ...s, done: false })) };
            copyContent = await this.writeTask(copy, { type: 'created', via: 'recurrence' });
            copyPath = copy.path;
          }
        }
      }
    }
    if (done) await this.checkHistoryPattern(t);
    if (undo && done) {
      const ask = await this.askTook(t);
      showSnackbar({
        key: `done-${t.id}`,
        message: `Done: ${t.title}${copyPath ? ' · next one added' : ''}`,
        ...(ask ? { ask: { question: 'How long did it take?', options: MINUTES.map((m) => ({ label: m < 60 ? `${m} min` : m === 60 ? '1 h' : '2 h+', run: () => void this.tookMinutes(t.id, m) })) } } : {}),
        action: {
          label: 'Undo',
          run: async () => {
            const now = await this.get(path);
            if (now) {
              await this.update(
                path,
                { status: t.status, completed_at: null, ...(opts.completeSubtasks ? { subtasks: prevSubtasks } : {}) },
                { skipTodayCheck: true, history: { type: 'reopened' } },
              );
            }
            if (copyPath) {
              const f = await this.db.files.get(copyPath);
              if (f && f.content === copyContent) await this.markDeleted(copyPath); // untouched: remove it
            }
          },
        },
      });
    }
    return next;
  }

  /** A21 layer 3: 3+ completions of the same title at regular gaps → offer to make it repeat. */
  private async checkHistoryPattern(t: Task) {
    if (t.recurrence) return;
    const { patternFromHistory, titleKey, completionTime } = await import('../core');
    const answers = (await this.db.kv.get<Record<string, string | null>>('repeatAnswers')) ?? {};
    const key = titleKey(t.title);
    if (key in answers) return;
    const files = await this.db.files.all();
    const same = [...tasksFromFiles(files), ...trashFromFiles(files)].filter((x) => titleKey(x.title) === key && (x.status === 'done' || x.path === t.path));
    const times = same.map((x) => (x.path === t.path ? new Date() : completionTime(x))).filter((d): d is Date => !!d);
    const rec = patternFromHistory(times);
    if (rec) await this.suggestRepeat(t, rec, 'history');
  }

  async toggleSubtask(path: string, index: number): Promise<void> {
    const t = await this.get(path);
    if (!t || !t.subtasks[index]) return;
    const nextDone = !t.subtasks[index].done;
    const subtasks = t.subtasks.map((s, i) => (i === index ? { ...s, done: nextDone, text: nextDone ? s.text.replace(/\s*⏳$/, '') : s.text } : s));
    await this.update(path, { subtasks }, { skipTodayCheck: true });

    // If this step links to a promoted child task, sync the child task's status too.
    const linked = this.linkedStepTitle(t.subtasks[index].text);
    if (linked) {
      const child = (await this.allTasks()).find((x) => x.path !== path && x.title.toLowerCase() === linked.toLowerCase());
      if (child && (child.status === 'done') !== nextDone) {
        await this.setStatus(child.path, nextDone ? 'done' : 'todo', false, { completeSubtasks: true, fromLinkedStep: true });
      }
    }

    // Auto-complete the parent when the last remaining step is checked off, or reopen if a step is unchecked.
    if (nextDone && t.status !== 'done' && subtasks.length > 0 && subtasks.every((s) => s.done)) {
      await this.setStatus(path, 'done', true);
    } else if (!nextDone && t.status === 'done') {
      await this.setStatus(path, 'todo', false);
    }
  }

  async addSubtask(path: string, text: string): Promise<void> {
    const clean = text.trim();
    if (!clean) return;
    const t = await this.get(path);
    if (!t) return;
    await this.update(path, { subtasks: [...t.subtasks, { text: clean, done: false }] }, { skipTodayCheck: true });
  }

  async toggleStar(path: string): Promise<void> {
    const t = await this.get(path);
    if (!t) return;
    const on = t.tags.includes(IMPORTANT_TAG);
    await this.update(path, { tags: on ? t.tags.filter((x) => x !== IMPORTANT_TAG) : [...t.tags, IMPORTANT_TAG] }, { skipTodayCheck: true });
  }

  // ---------- manual order (A23) ----------

  async setRank(path: string, rank: string): Promise<void> {
    await this.update(path, { rank }, { skipTodayCheck: true, history: false });
  }

  /** First drag in a list: give every task in it a key, in the order shown. */
  async rankList(paths: string[], keys: string[]): Promise<void> {
    for (let i = 0; i < paths.length; i++) {
      const t = await this.get(paths[i]);
      if (t && t.rank !== keys[i]) await this.update(paths[i], { rank: keys[i] }, { skipTodayCheck: true, history: false });
    }
  }

  // ---------- reminders (A20) ----------

  async setReminder(path: string, reminder: string | null): Promise<void> {
    await this.update(path, { reminder }, { skipTodayCheck: true });
  }

  async snooze(path: string, minutes: number | 'tomorrow', pressed = new Date()): Promise<void> {
    const at = minutes === 'tomorrow'
      ? new Date(pressed.getFullYear(), pressed.getMonth(), pressed.getDate() + 1, 9)
      : new Date(pressed.getTime() + minutes * 60_000);
    await this.update(path, { reminder: absReminder(at) }, { skipTodayCheck: true, history: { type: 'snoozed', to: absReminder(at) } });
  }

  // ---------- delegation (A16, A22) ----------

  async markDelegated(path: string, name: string | null): Promise<void> {
    const t = await this.get(path);
    if (!t) return;
    await this.update(path, { assignee: name?.trim() || t.assignee, tags: [...new Set([...t.tags, 'waiting'])] }, { skipTodayCheck: true, history: { type: 'delegated', to: name ?? undefined } });
  }

  async delegateStep(path: string, index: number, name: string): Promise<void> {
    const t = await this.get(path);
    if (!t || !t.subtasks[index]) return;
    const who = name.trim().replace(/^@/, '');
    const subtasks = t.subtasks.map((s, i) => (i === index ? { ...s, text: `${s.text.replace(/\s*@\S+\s*⏳?$/, '')} @${who} ⏳` } : s));
    await this.update(path, { subtasks }, { skipTodayCheck: true, history: { type: 'delegated', to: who, note: t.subtasks[index].text } });
  }

  // ---------- task ↔ step (A22) ----------

  async makeStepOf(path: string, parentPath: string): Promise<void> {
    const t = await this.get(path);
    const parent = await this.get(parentPath);
    if (!t || !parent || t.path === parent.path) return;
    const label = `${t.title}${t.due_date ? ` (due ${t.due_date})` : ''}`;
    const notes = t.notes.trim() ? `${parent.notes}\n\n${t.title}:\n${t.notes.trim().split('\n').map((l) => `  ${l}`).join('\n')}`.trim() : parent.notes;
    await this.update(parentPath, { subtasks: [...parent.subtasks, { text: label, done: t.status === 'done' }], notes }, { skipTodayCheck: true });
    await this.appendHistory(t.id, { t: Date.now(), type: 'merged', to: parent.title });
    await this.remove(path, true, `Merged into ${parent.title}`);
  }

  async groupUnderNew(paths: string[], title: string): Promise<string | null> {
    const tasks = (await Promise.all(paths.map((p) => this.get(p)))).filter((t): t is Task => !!t);
    if (!tasks.length) return null;
    const built = buildTask(title, { estimated_minutes: 60, category: tasks[0].category, urgency_score: Math.max(...tasks.map((t) => t.urgency_score)), tags: [] }, { project: tasks[0].project, taken: await this.taken(), source: 'typed', nameById: this.nameById() });
    if (!built) return null;
    built.task.subtasks = tasks.map((t) => ({ text: t.title, done: t.status === 'done' }));
    await this.writeTask(built.task, { type: 'created', via: 'group' });
    for (const t of tasks) await this.remove(t.path, false, `Grouped into ${title}`);
    return built.task.path;
  }

  /**
   * A step becomes its own task (inheriting the parent's project, due date if unset, and @contexts);
   * the step line becomes a clickable [[link]] whose completion stays in sync with the task.
   */
  async stepToTask(path: string, index: number): Promise<string | null> {
    const t = await this.get(path);
    const step = t?.subtasks[index];
    if (!t || !step) return null;

    // Avoid duplicating if the step is already linked to an existing task.
    const existingLink = this.linkedStepTitle(step.text);
    if (existingLink) {
      const existing = (await this.allTasks()).find((x) => x.path !== path && x.title.toLowerCase() === existingLink.toLowerCase());
      if (existing) {
        showSnackbar({
          key: `step-task-${existing.id}`,
          message: `Already a task: “${existing.title}”`,
          action: { label: 'Open', run: () => window.dispatchEvent(new CustomEvent('open-task', { detail: { path: existing.path } })) },
        });
        return existing.path;
      }
    }

    const text = (existingLink ?? step.text).replace(/\s*⏳$/, '').trim();
    if (!text) return null;
    const built = buildTask(text, classifyOffline(text, await this.learned()), {
      project: t.project,
      taken: await this.taken(),
      source: 'typed',
      nameById: this.nameById(),
    });
    if (!built) return null;

    // Inherit parent's due date (when the step had none) and @context tags so it shows up in the same list.
    const parentContexts = t.tags.filter((tag) => tag.startsWith('@'));
    const tags = [...new Set([...built.task.tags, ...parentContexts])];
    const childTask: Task = {
      ...built.task,
      status: step.done ? 'done' : 'todo',
      completed_at: step.done ? new Date().toISOString() : null,
      due_date: built.task.due_date ?? t.due_date,
      tags,
      notes: `Part of [[${t.title}]]`,
    };
    await this.writeTask(childTask, { type: 'created', via: `step of ${t.title}` });
    const subtasks = t.subtasks.map((s, i) => (i === index ? { ...s, text: `[[${childTask.title}]]` } : s));
    await this.update(path, { subtasks }, { skipTodayCheck: true });
    showSnackbar({
      key: `step-task-${childTask.id}`,
      message: `Created task “${childTask.title}”`,
      action: {
        label: 'Open',
        run: () => {
          if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('open-task', { detail: { path: childTask.path } }));
        },
      },
    });
    return childTask.path;
  }

  // ---------- Incubator (A18) ----------

  async toSomeday(path: string): Promise<void> {
    const t = await this.get(path);
    if (!t) return;
    await this.update(path, { project: INCUBATOR }, { skipTodayCheck: true });
  }

  async activate(path: string): Promise<void> {
    const t = await this.get(path);
    if (!t) return;
    await this.update(path, { project: INBOX }, { skipTodayCheck: true });
    await this.db.kv.set('incubatorShown', { ...((await this.db.kv.get<Record<string, number>>('incubatorShown')) ?? {}), [path]: Date.now() });
  }

  // ---------- notes (A14) ----------

  async createNote(project: string, title: string): Promise<string> {
    const taken = await this.taken();
    const path = uniquePath(project, title, taken);
    await this.db.files.put({ path, content: newNoteContent(title), rev: null, dirty: true, deleted: false, mtime: Date.now() });
    this.onChange();
    return path;
  }

  async saveNote(path: string, content: string): Promise<void> {
    let changed = false;
    await this.db.files.modify(path, (file) => {
      if (!file || file.deleted || file.content === content || isTaskContent(file.content)) return;
      changed = true;
      return { ...file, content, dirty: true, mtime: Date.now() };
    });
    if (changed) this.onChange();
  }

  /** "Make this a task" on a note. */
  async noteToTask(path: string): Promise<void> {
    const f = await this.db.files.get(path);
    if (!f || f.deleted || isTaskContent(f.content)) return;
    const title = noteTitle(path, f.content);
    const task: Task = { ...parseTaskFile(path, f.content, newId), ...classifyOffline(title, await this.learned()), title, status: 'todo' };
    task.pipeline_state = derivePipeline(task, await this.openIds());
    // Convert the note in place. The new-file path would create a second file.
    let converted = false;
    await this.db.files.modify(path, (now) => {
      if (!now || now.deleted || now.content !== f.content) return;
      converted = true;
      return { ...now, content: serializeTask(task), dirty: true, mtime: Date.now() };
    });
    if (converted) await this.afterWrite(task, { type: 'created', via: 'note' });
    else showSnackbar({ message: 'This note changed. Open it again before converting.' });
  }

  // ---------- sharing in (A22) ----------

  async importFile(content: string, name: string): Promise<Task | null> {
    if (/BEGIN:VCALENDAR/.test(content)) {
      const { parseIcsEvent } = await import('../core');
      const ev = parseIcsEvent(content);
      if (!ev) return null;
      const r = await this.capture(`${ev.title} ${ev.date}${ev.time ? ` at ${ev.time}` : ''}`, 'import', { snackbar: true });
      return r ? r.done : null;
    }
    const t = importShared(content, name);
    const path = uniquePath(INBOX, this.nameById() ? t.id : t.title, await this.taken());
    const task = { ...t, path, project: INBOX };
    await this.writeTask(task, { type: 'created', via: 'import' });
    return task;
  }

  // ---------- bin (§7.1) ----------

  private async moveFile(from: string, to: string): Promise<string> {
    const f = await this.db.files.get(from);
    if (!f) return from;
    const taken = await this.taken();
    let path = to;
    for (let n = 2; taken.has(path.toLowerCase()); n++) path = to.replace(/(\.\w+)$/, ` (${n})$1`);
    await this.db.files.put({ path, content: f.content, rev: null, dirty: true, deleted: false, mtime: Date.now() });
    await this.markDeleted(from);
    return path;
  }

  private async trashIndex(): Promise<TrashEntry[]> {
    const f = await this.db.files.get(TRASH_INDEX);
    try {
      return f && !f.deleted ? ((JSON.parse(f.content) as { entries: TrashEntry[] }).entries ?? []) : [];
    } catch {
      return [];
    }
  }

  private async writeTrashIndex(entries: TrashEntry[]): Promise<void> {
    const prev = await this.db.files.get(TRASH_INDEX);
    await this.db.files.put({ path: TRASH_INDEX, content: JSON.stringify({ entries }, null, 1), rev: prev?.rev ?? null, base: prev?.base, syncedAt: prev?.syncedAt, dirty: true, deleted: false, mtime: Date.now() });
  }

  async binEntries(): Promise<(TrashEntry & { task: Task })[]> {
    const files = (await this.db.files.all()).filter((f) => !f.deleted && areaOf(f.path) === 'trash' && f.path.toLowerCase().endsWith('.md'));
    const idx = new Map((await this.trashIndex()).map((e) => [e.path.toLowerCase(), e] as const));
    return files
      .map((f) => {
        const task = parseTaskFile(f.path, f.content, newId);
        const e = idx.get(f.path.toLowerCase());
        return { path: f.path, from: e?.from ?? f.path.replace(/^\/_Trash/i, ''), at: e?.at ?? f.mtime, title: task.title, task };
      })
      .sort((a, b) => b.at - a.at);
  }

  private async markDeleted(path: string): Promise<LocalFile | null> {
    const f = await this.db.files.get(path);
    if (!f) return null;
    if (!f.rev) await this.db.files.remove(path);
    else await this.db.files.put({ ...f, deleted: true, dirty: false, mtime: Date.now() });
    this.onChange();
    return f;
  }

  /** Delete = move to the bin for 30 days (configurable). Undo restores it. */
  async remove(path: string, withUndo = true, reason?: string): Promise<void> {
    await this.removeToBin(path, withUndo, reason);
  }

  /** As remove(), returning where the file went in the bin (for the assistant's Undo). */
  async removeToBin(path: string, withUndo = true, reason?: string): Promise<string | null> {
    const t = await this.get(path);
    const f = await this.db.files.get(path);
    if (!f) return null;
    const binPath = await this.moveFile(path, `/${TRASH}${path}`);
    await this.writeTrashIndex([...(await this.trashIndex()).filter((e) => e.path.toLowerCase() !== binPath.toLowerCase()), { path: binPath, from: path, at: Date.now(), title: t?.title ?? path }]);
    if (t) {
      await this.appendHistory(t.id, { t: Date.now(), type: 'deleted', note: reason });
      void this.syncCalendar(t, null);
      await cardStore.remove(`ev-${t.id}`);
      await cardStore.remove(`rep-${t.id}`);
    }
    showSnackbar({ key: `del-${path}`, message: withUndo ? `${reason ?? 'Moved to bin'}: ${t?.title ?? ''}` : reason ?? 'Removed', action: withUndo ? { label: 'Undo', run: () => void this.restore(binPath) } : undefined });
    return binPath;
  }

  async restore(binPath: string): Promise<string | null> {
    const entry = (await this.trashIndex()).find((e) => e.path.toLowerCase() === binPath.toLowerCase());
    const from = entry?.from ?? binPath.replace(/^\/_Trash/i, '');
    const path = await this.moveFile(binPath, from);
    await this.writeTrashIndex((await this.trashIndex()).filter((e) => e.path.toLowerCase() !== binPath.toLowerCase()));
    const t = await this.get(path);
    if (t) {
      await this.appendHistory(t.id, { t: Date.now(), type: 'restored' });
      if (t.calendar_event && this.calendar) void this.calendar.upsert(t);
    }
    return path;
  }

  async deleteForever(binPaths: string[]): Promise<void> {
    for (const p of binPaths) await this.markDeleted(p);
    const set = new Set(binPaths.map((p) => p.toLowerCase()));
    await this.writeTrashIndex((await this.trashIndex()).filter((e) => !set.has(e.path.toLowerCase())));
  }

  /** Auto-purge, at most once a day per device. */
  async purgeBin(): Promise<void> {
    const days = this.getSettings().trashDays;
    if (!days) return;
    const today = todayStr();
    if ((await this.db.kv.get<string>('lastPurge')) === today) return;
    await this.db.kv.set('lastPurge', today);
    const cutoff = Date.now() - days * 86_400_000;
    const old = (await this.binEntries()).filter((e) => e.at < cutoff).map((e) => e.path);
    if (old.length) await this.deleteForever(old);
  }

  // ---------- round 3 ----------

  /** S19: a hand edit of pipeline_state in another tool is applied to Hacer's own fields (D18). */
  async applyExternalPipelines(): Promise<void> {
    const tasks = await this.allTasks();
    const open = new Set(tasks.filter((x) => x.status !== 'done').map((x) => x.id));
    const last = (await this.db.kv.get<Record<string, PipelineState>>('pipelineWritten')) ?? {};
    for (const t of tasks) {
      if (!t.pipeline_state || t.pipeline_state === derivePipeline(t, open) || t.pipeline_state === last[t.id]) continue;
      const patch = applyPipeline(t, t.pipeline_state);
      await this.update(t.path, patch as TaskPatch, { skipTodayCheck: true, history: { type: 'edited', note: `pipeline_state set to ${t.pipeline_state} elsewhere` } });
    }
  }

  async setCustomStatus(path: string, status: string | null): Promise<void> {
    await this.update(path, { custom_status: status?.trim() || null }, { skipTodayCheck: true });
  }

  async statuses(): Promise<string[]> {
    const f = await this.db.files.get('/_config/statuses.json');
    try {
      const list = f && !f.deleted ? (JSON.parse(f.content) as string[]) : null;
      if (Array.isArray(list) && list.length) return list;
    } catch {
      /* default */
    }
    const { DEFAULT_STATUSES } = await import('../core');
    return DEFAULT_STATUSES;
  }

  async saveStatuses(list: string[]): Promise<void> {
    await this.writeFile('/_config/statuses.json', JSON.stringify([...new Set(list.map((x) => x.trim()).filter(Boolean))].slice(0, 12), null, 1));
  }

  private async writeFile(path: string, content: string): Promise<void> {
    const prev = await this.db.files.get(path);
    if (prev && !prev.deleted && prev.content === content) return;
    await this.db.files.put({ path, content, rev: prev?.rev ?? null, base: prev?.base, syncedAt: prev?.syncedAt, dirty: true, deleted: false, mtime: Date.now() });
    this.onChange();
  }

  // ---------- S32 / S33 raw file access (private notes, assistant undo) ----------

  async readRaw(path: string): Promise<string | null> {
    const f = await this.db.files.get(path);
    return f && !f.deleted ? f.content : null;
  }

  /** Write a file as-is, or delete it (null). Used to undo assistant changes and store private notes. */
  async writeRaw(path: string, content: string | null): Promise<void> {
    if (content === null) await this.markDeleted(path);
    else await this.writeFile(path, content);
  }

  async livePaths(): Promise<Set<string>> {
    return new Set((await this.db.files.all()).filter((f) => !f.deleted).map((f) => f.path));
  }

  /** S33: a task made from structured fields (assistant, sorted voice note). */
  async createStructured(f: TaskFields & { title: string; subtasks?: string[] }, via: string, source: Source = 'assistant'): Promise<Task | null> {
    const project = f.pipeline_state === 'someday' ? INCUBATOR : f.pipeline_state === 'inbox' ? INBOX : f.project ? await this.resolveProject(f.project) : INBOX;
    const guess = classifyOffline(f.title, await this.learned());
    const built = buildTask(f.title, { ...guess, ...(f.estimated_minutes ? { estimated_minutes: f.estimated_minutes } : {}), ...(f.urgency_score ? { urgency_score: f.urgency_score } : {}), ...(f.energy_level ? { energy_level: f.energy_level } : {}), ...(f.category ? { category: f.category } : {}) }, { project, taken: await this.taken(), source, nameById: this.nameById() });
    if (!built) return null;
    let due = f.due_date !== undefined ? f.due_date : f.due_week ? null : f.pipeline_state === 'today' ? todayStr() : f.due_part ? dayFor(f.due_part, new Date()) : null;
    let dueWeek = due ? null : (f.due_week ?? null);
    const dueTime = due ? (f.due_time ?? null) : null;
    // A repeating task sits on a day its rule allows, unless it's a flexible weekly task (due_week without due_date).
    if (f.repeat && !(dueWeek && isWeekBasedRec(f.repeat))) {
      due = repeatStart(f.repeat, due, dueTime);
      if (due) dueWeek = null;
    }
    const tags = [...new Set([...built.task.tags, ...(f.tags ?? []), ...(f.starred ? [IMPORTANT_TAG] : []), ...(f.must_not_miss ? [NAG_TAG] : [])])].filter((x) => !f.remove_tags?.includes(x));
    const t: Task = {
      ...built.task,
      due_date: due,
      start_date: f.start_date ?? null,
      due_week: dueWeek,
      due_time: dueTime,
      due_part: due && !dueTime ? (f.due_part ?? null) : null,
      ...(f.duration ? { duration: f.duration } : {}),
      ...(f.timer ? { timer: true } : {}),
      tags,
      notes: f.notes ?? '',
      subtasks: (f.subtasks ?? []).map((text) => ({ text, done: false })),
      ...(f.repeat ? { recurrence: f.repeat } : {}),
      ...(f.reminder ? { reminder: f.reminder } : {}),
      ...(f.status ? { status: f.status } : {}),
      ...(f.custom_status ? { custom_status: f.custom_status } : {}),
      ...(f.snooze_until ? { snoozed_until: isoLocal(new Date(`${f.snooze_until}:00`)) } : {}),
      ...(f.waits_for?.length ? { blocked_by: f.waits_for } : {}),
    };
    await this.writeTask(t, { type: 'created', via });
    return t;
  }

  /** Spreadsheet import: one task per draft. Returns the new files' paths (for Undo). */
  async importDrafts(drafts: Draft[], opts: { into?: string | null; includeDone: boolean; onProgress?: (done: number, total: number) => void }): Promise<string[]> {
    const list = drafts.filter((d) => opts.includeDone || !d.done);
    const paths: string[] = [];
    for (const [i, d] of list.entries()) {
      const t = await this.createStructured(
        { title: d.title, notes: d.notes || undefined, project: opts.into ?? d.project ?? INBOX, due_date: d.due_date, due_time: d.due_time, due_part: d.due_part ?? null, ...(d.minutes ? { estimated_minutes: d.minutes } : {}), ...(d.urgency ? { urgency_score: d.urgency } : {}), tags: d.tags, starred: d.important, subtasks: d.steps },
        'import',
        'import',
      );
      if (!t) continue;
      if (d.recurrence || d.done) await this.update(t.path, { ...(d.recurrence ? { recurrence: d.recurrence } : {}), ...(d.done ? { status: 'done' as const, completed_at: new Date().toISOString() } : {}) }, { skipTodayCheck: true, history: false });
      paths.push(t.path);
      opts.onProgress?.(i + 1, list.length);
    }
    return paths;
  }

  /** S33: apply assistant fields to an existing task. */
  async patchFromFields(path: string, f: TaskFields): Promise<Task | null> {
    const t = await this.get(path);
    if (!t) return null;
    const patch: TaskPatch = {};
    if (f.title) patch.title = f.title;
    if (f.due_date !== undefined) patch.due_date = f.due_date;
    if (f.start_date !== undefined) patch.start_date = f.start_date;
    if (f.due_week !== undefined) patch.due_week = f.due_week;
    if (f.due_time !== undefined) patch.due_time = f.due_time;
    if (f.due_part !== undefined) {
      patch.due_part = f.due_part;
      if (f.due_part && !t.due_date && f.due_date === undefined && !f.due_week) patch.due_date = dayFor(f.due_part, new Date());
    }
    if (f.estimated_minutes) patch.estimated_minutes = f.estimated_minutes;
    if (f.duration) patch.duration = f.duration;
    if (f.timer !== undefined) patch.timer = f.timer;
    if (f.urgency_score) patch.urgency_score = f.urgency_score;
    if (f.energy_level !== undefined) patch.energy_level = f.energy_level;
    if (f.notes) patch.notes = t.notes ? `${t.notes}\n\n${f.notes}` : f.notes;
    let tags = f.tags ? [...new Set([...t.tags, ...f.tags])] : t.tags;
    if (f.starred !== undefined) tags = f.starred ? [...new Set([...tags, IMPORTANT_TAG])] : tags.filter((x) => x !== IMPORTANT_TAG);
    if (f.must_not_miss !== undefined) tags = f.must_not_miss ? [...new Set([...tags, NAG_TAG])] : tags.filter((x) => x !== NAG_TAG);
    if (f.remove_tags?.length) tags = tags.filter((x) => !f.remove_tags!.includes(x));
    if (tags !== t.tags) patch.tags = tags;
    if (f.pipeline_state === 'someday') patch.project = INCUBATOR;
    else if (f.pipeline_state) {
      const p = applyPipeline(t, f.pipeline_state);
      if (f.due_date === undefined && 'due_date' in p) patch.due_date = p.due_date;
      if (f.due_week === undefined && 'due_week' in p) patch.due_week = p.due_week;
      if (p.project) patch.project = p.project;
      if (p.status && p.status !== t.status) patch.status = p.status;
    }
    if (f.project && f.pipeline_state !== 'someday' && f.pipeline_state !== 'inbox') patch.project = f.project;
    // Repeats, reminders and the rest of task details (same fields as the task sheet).
    if (f.category) patch.category = f.category;
    if (f.repeat !== undefined) {
      patch.recurrence = f.repeat;
      const effDue = patch.due_date !== undefined ? patch.due_date : t.due_date;
      const effWeek = patch.due_week !== undefined ? patch.due_week : t.due_week;
      if (f.repeat && !(effWeek && !effDue && isWeekBasedRec(f.repeat))) {
        patch.due_date = repeatStart(f.repeat, effDue, patch.due_time !== undefined ? patch.due_time : t.due_time);
        if (patch.due_date) patch.due_week = null;
      }
    }
    if (f.reminder !== undefined) patch.reminder = f.reminder;
    if (f.status && t.status !== 'done' && !patch.status && f.status !== t.status) patch.status = f.status;
    if (f.custom_status !== undefined) patch.custom_status = f.custom_status;
    if (f.snooze_until !== undefined) patch.snoozed_until = f.snooze_until ? isoLocal(new Date(`${f.snooze_until}:00`)) : null;
    if (f.waits_for) {
      const all = await this.allTasks();
      patch.blocked_by = f.waits_for.filter((id) => id !== t.id && !createsLoop(all, t.id, id));
    }
    // The changed fields go in the history (and let "reminders: this device's tasks" pick a new reminder up).
    const fields = diffTask(t, { ...t, ...patch, tags: patch.tags ?? t.tags, subtasks: t.subtasks });
    return this.update(path, patch, { skipTodayCheck: true, history: { type: 'edited', via: 'assistant', ...(Object.keys(fields).length ? { fields } : {}) } });
  }

  async appendSteps(path: string, steps: string[]): Promise<Task | null> {
    const t = await this.get(path);
    if (!t) return null;
    const have = new Set(t.subtasks.map((x) => x.text.toLowerCase()));
    const add = steps.filter((x) => !have.has(x.toLowerCase())).map((text) => ({ text, done: false }));
    return this.update(path, { subtasks: [...t.subtasks, ...add] }, { skipTodayCheck: true });
  }

  /** S22: hide until a moment (null = wake now). */
  async snoozeTask(path: string, until: Date | null): Promise<void> {
    await this.update(path, { snoozed_until: until ? isoLocal(until) : null }, { skipTodayCheck: true, history: { type: 'snoozed', to: until ? isoLocal(until) : 'woken' } });
  }

  /** S24 */
  async setBlockedBy(path: string, ids: string[]): Promise<boolean> {
    const t = await this.get(path);
    if (!t) return false;
    const tasks = await this.allTasks();
    if (ids.some((id) => id === t.id || createsLoop(tasks, t.id, id))) {
      showSnackbar({ key: 'loop', message: 'That would make the two tasks wait for each other.' });
      return false;
    }
    await this.update(path, { blocked_by: [...new Set(ids)] }, { skipTodayCheck: true });
    return true;
  }

  /** Drop links to tasks that no longer exist, so nothing waits forever. */
  async tidyDependencies(): Promise<void> {
    const tasks = await this.allTasks();
    const ids = new Set(tasks.map((t) => t.id));
    for (const t of tasks) {
      const keep = (t.blocked_by ?? []).filter((id) => ids.has(id));
      if (keep.length !== (t.blocked_by ?? []).length) await this.update(t.path, { blocked_by: keep }, { skipTodayCheck: true, history: { type: 'edited', note: 'A task it waited for was deleted' } });
    }
  }

  async setChips(path: string, chips: Chip[]): Promise<void> {
    await this.update(path, { chips }, { skipTodayCheck: true });
  }

  /** S23: once per day across devices (/_config/rollover.json). Returns paths for the morning sheet. */
  async runRollover(mode: RolloverMode): Promise<string[]> {
    const today = todayStr();
    const f = await this.db.files.get('/_config/rollover.json');
    let state: { date: string; mode: string; moved: string[] } | null = null;
    try {
      state = f && !f.deleted ? JSON.parse(f.content) : null;
    } catch {
      state = null;
    }
    if (state?.date === today) return state.mode === 'morning' ? state.moved : [];
    const missed = missedTasks(await this.allTasks());
    const moved: string[] = [];
    if (mode !== 'snowball')
      for (const t of missed) {
        const next = await this.update(t.path, mode === 'clean' ? { due_date: null, due_time: null, failed_execution: true } : { due_date: null, due_time: null }, { skipTodayCheck: true, history: { type: 'edited', note: mode === 'clean' ? 'Didn’t happen: moved to Later' : 'Didn’t happen: waiting for your decision' } });
        if (next) moved.push(next.path);
      }
    await this.writeFile('/_config/rollover.json', JSON.stringify({ date: today, mode, moved }));
    return mode === 'morning' ? moved : [];
  }

  /** Auto-archive done tasks older than N days. Returns the number moved. */
  async autoArchive(days: number): Promise<number> {
    let moved = 0;
    for (const t of archivable(await this.allTasks(), days)) {
      const folder = folderFor(t.project);
      await this.moveFile(t.path, `/_Archive/${t.project}${t.path.slice(folder.length)}`);
      moved++;
    }
    return moved;
  }

  /** Restore a task from /_Archive/ back to its project (or Inbox) avoiding collisions. */
  async restoreArchived(archivePath: string): Promise<string | null> {
    const f = await this.db.files.get(archivePath);
    if (!f || f.deleted) return null;
    const rel = archivePath.replace(/^\/_Archive\//i, '');
    const slash = rel.lastIndexOf('/');
    const proj = slash > 0 ? rel.slice(0, slash) : INBOX;
    const fileName = slash >= 0 ? rel.slice(slash + 1) : rel;
    const baseFolder = folderFor(proj);
    const taken = await this.taken();
    let dest = `${baseFolder}/${fileName}`;
    let n = 2;
    while (taken.has(dest.toLowerCase())) {
      dest = `${baseFolder}/${fileName.replace(/\.md$/i, '')} (${n++}).md`;
    }
    await this.moveFile(archivePath, dest);
    return dest;
  }

  // ---- S21 task templates and attachments ----

  /** A template's steps, with {{title}} and {{due}} / {{due-2d}} filled in from the task. */
  private templateSteps(items: string[], t: Task): string[] {
    return items.map((s) =>
      s.replace(/\{\{title\}\}/g, t.title).replace(/\{\{due(?:([+-]\d+)d)?\}\}/g, (_, off?: string) => {
        if (!t.due_date) return 'the due date';
        const [y, m, d] = t.due_date.split('-').map(Number);
        const x = new Date(y, m - 1, d + (off ? +off : 0));
        return x.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
      }),
    );
  }

  private async taskTemplate(path: string): Promise<TaskTemplate | null> {
    const content = await this.readRaw(path);
    return content === null ? null : parseTaskTemplate(path, content);
  }

  /** Add a template's steps to a task that's already there (steps it has are skipped). */
  async applyTaskTemplate(path: string, templatePath: string): Promise<void> {
    const t = await this.get(path);
    const tpl = await this.taskTemplate(templatePath);
    if (!t || !tpl) return;
    const have = new Set(t.subtasks.map((s) => s.text.toLowerCase()));
    const steps = this.templateSteps(tpl.items, t).filter((x) => !have.has(x.toLowerCase()));
    await this.update(path, { subtasks: [...t.subtasks, ...steps.map((text) => ({ text, done: false }))] }, { skipTodayCheck: true, history: { type: 'edited', note: `Template: ${tpl.name}` } });
  }

  /** A fresh task in the Inbox with all of a template's steps unticked. The template itself never changes. */
  async addFromTaskTemplate(templatePath: string, opts: { title?: string; due_date?: string } = {}): Promise<Task | null> {
    const tpl = await this.taskTemplate(templatePath);
    if (!tpl) return null;
    const guess = classifyOffline(tpl.name, await this.learned());
    const place = { project: INBOX, taken: await this.taken(), source: 'template' as const, nameById: this.nameById() };
    // A name that's only a lead-in ("To do:") leaves no title once tidied.
    const built = buildTask(opts.title ?? tpl.name, guess, place) ?? buildTask(tpl.name, guess, place) ?? buildTask('List', guess, place);
    if (!built) return null;
    const task: Task = { ...built.task, ...(opts.due_date ? { due_date: opts.due_date } : {}) };
    const t: Task = { ...task, subtasks: this.templateSteps(tpl.items, task).map((text) => ({ text, done: false })) };
    await this.writeTask(t, { type: 'created', via: `template ${tpl.name}` });
    showSnackbar({ key: `tpl-${t.id}`, message: `Added to Inbox: ${t.title}`, action: { label: 'Undo', run: () => void this.remove(t.path, false) } });
    return t;
  }

  /**
   * Create a template, or change the one at `from` (a new name moves the file). Returns its path, or null
   * when another template already has that name, so one never silently replaces another.
   */
  async saveTaskTemplate(name: string, items: string[], from: string | null = null): Promise<string | null> {
    name = name.replace(/\s+/g, ' ').trim();
    if (!name || !items.length) return null;
    const want = taskTemplatePath(name);
    const same = from !== null && [taskTemplatePath(name), `/${TEMPLATES}/Workflows/${fileStem(name, 40)}.md`].some((p) => p.toLowerCase() === from.toLowerCase());
    if (!same && (await this.taken()).has(want.toLowerCase())) return null;
    const path = same ? from! : want;
    await this.writeFile(path, serializeTaskTemplate(name, items, (from && (await this.readRaw(from))) || ''));
    if (from && !same) await this.markDeleted(from);
    return path;
  }

  async removeTaskTemplate(path: string): Promise<void> {
    const content = await this.readRaw(path);
    if (content === null) return;
    await this.markDeleted(path);
    showSnackbar({ key: `del-${path}`, message: `Template deleted: ${parseTaskTemplate(path, content)?.name ?? ''}`, action: { label: 'Undo', run: () => void this.writeRaw(path, content) } });
  }

  /** Optional on-demand fetcher wired by runtime (Mirror.fetchFileNow) for lazy-synced attachments. */
  fetchAttachment: ((path: string) => Promise<string | null>) | null = null;

  /** Images & PDFs are stored as base64 text next to the tasks, so they sync (and encrypt) like everything else. */
  async addAttachment(taskId: string, name: string, dataUrl: string): Promise<string> {
    const safe = fileStem(name.replace(/\.[^.]+$/, ''), 40) + (/\.(\w{2,4})$/.exec(name)?.[0] ?? '');
    const path = `/_attachments/${taskId}/${safe}.b64`;
    await this.writeFile(path, dataUrl);
    return `attachment:${taskId}/${safe}`;
  }

  async attachmentUrl(ref: string): Promise<string | null> {
    const path = `/_attachments/${ref.replace(/^attachment:/, '')}.b64`;
    const f = await this.db.files.get(path);
    if (!f || f.deleted) return null;
    if (f.content.startsWith('data:')) return f.content;
    if (f.content.startsWith('__hacer_lazy__:') && this.fetchAttachment) {
      const fetched = await this.fetchAttachment(path);
      return fetched && fetched.startsWith('data:') ? fetched : null;
    }
    return null;
  }

  // ---- S25 habits ----

  async habits(): Promise<Habit[]> {
    const f = await this.db.files.get(HABITS_PATH);
    return f && !f.deleted ? parseHabits(f.content) : [];
  }

  async saveHabits(list: Habit[]): Promise<void> {
    const old = new Map((await this.habits()).map((h) => [h.id, h]));
    await this.writeFile(HABITS_PATH, serializeHabits(list.map((h) => rememberGoal(old.get(h.id), h))));
  }

  /** Add a habit, or save changes to one (it keeps its place). Returns it as saved. */
  async saveHabit(h: Habit): Promise<Habit> {
    return withLock('hacer-habits', async () => {
      const all = await this.habits();
      let id = h.id;
      if (!id) {
        const base = habitId(h.name);
        id = base;
        for (let n = 2; all.some((x) => x.id === id); n++) id = `${base}_${n}`;
      }
      const next: Habit = { ...h, id, name: h.name.trim(), days: fromMonday(h.days), started: h.started ?? (h.id ? null : todayStr()) };
      await this.saveHabits(all.some((x) => x.id === id) ? all.map((x) => (x.id === id ? next : x)) : [...all, next]);
      return next;
    });
  }

  /** The days it was logged stay, so putting it back brings its streak back too. */
  async removeHabit(id: string): Promise<void> {
    await withLock('hacer-habits', async () => this.saveHabits((await this.habits()).filter((x) => x.id !== id)));
  }

  /** Put one habit back exactly as it was, at its place in the list (assistant Undo). Others aren't touched. */
  async putHabitBack(h: Habit, index: number): Promise<void> {
    await withLock('hacer-habits', async () => {
      const all = await this.habits();
      const next = all.some((x) => x.id === h.id) ? all.map((x) => (x.id === h.id ? h : x)) : [...all.slice(0, index), h, ...all.slice(index)];
      await this.writeFile(HABITS_PATH, serializeHabits(next));
    });
  }

  async journal(date = todayStr()): Promise<DayLog> {
    const f = await this.db.files.get(journalPath(date));
    return f && !f.deleted ? parseJournal(f.path, f.content) : { date, habits: {}, note: '' };
  }

  /** Tap: yes/no flips; counts add one step. `value` sets it exactly. Creates the day's file on first log (D29). */
  async logHabit(h: Habit, opts: { value?: number | boolean | typeof SMALL | typeof REST; date?: string } = {}): Promise<void> {
    await this.changeLog(opts.date ?? todayStr(), h.id, (cur) => (opts.value !== undefined ? opts.value : h.kind === 'bool' ? cur !== true : (typeof cur === 'number' ? cur : 0) + h.step));
  }

  /** Read and change one habit's entry for a day in one go (undefined = no entry). Returns what it was. */
  async changeLog(date: string, id: string, change: (cur: DayLog['habits'][string] | undefined) => DayLog['habits'][string] | undefined): Promise<DayLog['habits'][string] | undefined> {
    return withLock(`hacer-journal-${date}`, async () => {
      const log = await this.journal(date);
      const { [id]: cur, ...others } = log.habits;
      const next = change(cur);
      log.habits = next === undefined ? others : { ...log.habits, [id]: next };
      await this.writeFile(journalPath(date), serializeJournal(log));
      return cur;
    });
  }

  // ---- S26 milestones ----

  async createMilestone(title: string, date: string, yearly: boolean): Promise<string> {
    const path = `/Events/${fileStem(title, 60)}.md`;
    await this.writeFile(path, milestoneContent({ title, date, yearly, icon: guessIcon(title), template: guessTemplate(title) }));
    return path;
  }

  milestonesFrom(files: LocalFile[]): Milestone[] {
    return files.filter((f) => !f.deleted && isEventPath(f.path)).map((f) => parseMilestone(f.path, f.content)).filter((m): m is Milestone => !!m);
  }

  async prepFor(m: Milestone): Promise<string> {
    const f = m.template ? (await this.db.files.all()).find((x) => !x.deleted && x.path.toLowerCase() === `/templates/events/${m.template!.toLowerCase()}.md`) : null;
    return f ? f.content : m.template ? (EVENT_TEMPLATES[m.template] ?? '') : '';
  }

  /** Creates prep tasks whose T-minus day has come; stable ids mean one copy across devices. */
  async spawnEventTasks(): Promise<void> {
    const files = await this.db.files.all();
    const ids = new Set(tasksFromFiles(files, (p) => p.toLowerCase().endsWith('.md')).map((t) => t.id));
    for (const m of this.milestonesFrom(files)) {
      for (const sp of dueSpawns(m, parsePrep(await this.prepFor(m), m.title))) {
        if (ids.has(sp.id)) continue;
        const built = buildTask(sp.title, { ...classifyOffline(sp.title), urgency_score: sp.urgency }, { project: INBOX, taken: await this.taken(), source: 'template', nameById: this.nameById() });
        if (!built) continue;
        await this.writeTask({ ...built.task, id: sp.id, due_date: sp.due, notes: `For ${m.title} (${m.date}).` }, { type: 'created', via: `countdown ${m.title}` });
        ids.add(sp.id);
      }
      // Yearly milestones roll to next year once they've passed.
      if (m.yearly && m.storedDate < todayStr() && m.date !== m.storedDate) {
        const f = files.find((x) => x.path === m.path)!;
        await this.writeFile(m.path, f.content.replace(/^event_date:.*$/m, `event_date: "${m.date}"`));
      }
    }
  }

  // ---------- one-time layout migration (D9) ----------

  /** Root project folders → /Projects/<name>. Safe to run on every start. */
  async migrateLayout(): Promise<number> {
    let n = 0;
    for (const f of await this.db.files.all()) {
      if (f.deleted) continue;
      const to = migratedPath(f.path);
      if (!to || !(f.path.toLowerCase().endsWith('.md') || f.path.endsWith(`/${PROJECT_META_FILE}`))) continue;
      await this.moveFile(f.path, to);
      n++;
    }
    return n;
  }

  /** Rename every task file to id-based (encryption on) or title-based (off) names. */
  async renameAll(byId: boolean): Promise<void> {
    const files = (await this.db.files.all()).filter((f) => !f.deleted && f.path.toLowerCase().endsWith('.md') && isTaskContent(f.content));
    const taken = await this.taken(); // notes and goals too, not only tasks: a task never takes their file
    for (const f of files) {
      const t = parseTaskFile(f.path, f.content, newId);
      const stem = f.path.split('/').pop()!.replace(/\.md$/i, '');
      const want = byId ? t.id : t.title;
      if (stem === want || stem.startsWith(`${want} (`)) {
        await this.db.files.put({ ...f, dirty: true, mtime: Date.now() });
        continue;
      }
      taken.delete(f.path.toLowerCase());
      const folder = f.path.slice(0, f.path.lastIndexOf('/'));
      let path = `${folder}/${fileStem(want)}.md`;
      for (let n = 2; taken.has(path.toLowerCase()); n++) path = `${folder}/${fileStem(want)} (${n}).md`;
      taken.add(path.toLowerCase());
      await this.markDeleted(f.path);
      await this.db.files.put({ path, content: f.content, rev: null, dirty: true, deleted: false, mtime: Date.now() });
    }
    for (const f of await this.db.files.all()) if (!f.deleted && !f.path.toLowerCase().endsWith('.md')) await this.db.files.put({ ...f, dirty: true, mtime: Date.now() });
    this.onChange();
  }
}
