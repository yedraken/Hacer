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
  looksLikeEvent,
  metaPath,
  migratedPath,
  moveInOrder,
  newId,
  newNoteContent,
  nextOccurrence,
  parseLog,
  parseProjectMeta,
  parseQuickAdd,
  parseTaskFile,
  serializeProjectMeta,
  serializeTask,
  stage1,
  suggestRec,
  templateFromTasks,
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
import type { Capture, LocalDb, LocalFile } from '../storage/repo';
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

const parseCache = new Map<string, Task>();
/** Active task files (Inbox + projects), parsed. Notes, Incubator, Templates, bin and history are excluded. */
export function tasksFromFiles(files: LocalFile[], filter: (p: string) => boolean = isActiveTaskPath): Task[] {
  const out: Task[] = [];
  for (const f of files) {
    if (f.deleted || !filter(f.path)) continue;
    const key = f.path + '\u0000' + f.content;
    let t = parseCache.get(key);
    if (!t) {
      if (!isTaskContent(f.content) && f.content.trim()) continue; // a note (A14)
      t = parseTaskFile(f.path, f.content, newId);
      parseCache.set(key, t);
    }
    out.push(t);
  }
  if (parseCache.size > 8000) parseCache.clear();
  return out;
}

export const incubatorFromFiles = (files: LocalFile[]) => tasksFromFiles(files, isIncubatorPath);
export const trashFromFiles = (files: LocalFile[]) => tasksFromFiles(files, (p) => areaOf(p) === 'trash' && p.toLowerCase().endsWith('.md'));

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
export function logsFromFiles(files: LocalFile[]): Map<string, HistoryEvent[]> {
  const out = new Map<string, HistoryEvent[]>();
  for (const f of files) if (!f.deleted && areaOf(f.path) === 'history') out.set(f.path.split('/').pop()!.replace(/\.jsonl$/i, ''), parseLog(f.content));
  return out;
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
  ) {}

  hasAi(): boolean {
    const id = this.getSettings().ai.triageProvider;
    return !!id && keyVault.has(id) && this.getSettings().sorting !== 'offline-only';
  }

  // ---------- capture & triage ----------

  async capture(raw: string, source: Source, opts: { project?: string; snackbar?: boolean; today?: boolean; due?: string | null } = {}): Promise<CaptureResult | null> {
    if (!raw.trim()) return null;
    const c: Capture = { id: newId(), raw: raw.trim(), source, project: opts.project ?? INBOX, createdAt: Date.now(), ...(opts.due !== undefined ? { due: opts.due } : {}) };
    if (opts.today && !parseQuickAdd(c.raw).due_date && !parseQuickAdd(c.raw).someday) c.raw = `${c.raw} today`;
    await this.db.captures.put(c);
    const snack = opts.snackbar ?? true;
    const key = `cap-${c.id}`;
    const done = this.triage(c).then((t) => {
      if (snack && t) showSnackbar({ key, message: `Added: ${t.title}${t.due_date ? ` · ${t.due_date === todayStr() ? 'today' : t.due_date}${t.due_time ? ` ${t.due_time}` : ''}` : ''}`, action: { label: 'Undo', run: () => void this.remove(t.path, false) } });
      else if (snack) showSnackbar({ key, message: `Saved: ${parseQuickAdd(c.raw).title} · waiting for AI` });
      return t;
    });
    return { capture: c, done };
  }

  triage(c: Capture): Promise<Task | null> {
    if (!this.triageHere) return Promise.resolve(null);
    const existing = this.inFlight.get(c.id);
    if (existing) return existing;
    const p = this.runTriage(c).finally(() => this.inFlight.delete(c.id));
    this.inFlight.set(c.id, p);
    return p;
  }

  private async learned(): Promise<Learned> {
    return (await this.db.kv.get<Learned>('learned')) ?? {};
  }

  /** Stage 1 → (AI first: Stage 2) → offline classifier. Only "AI first" mode leaves captures waiting. */
  private async runTriage(c: Capture): Promise<Task | null> {
    const parsed = parseQuickAdd(c.raw);
    const s = this.getSettings();
    const rule = stage1(c.raw);
    let result: TriageResult | null = rule;
    let via = rule ? 'rule' : 'offline';
    if (!result && s.sorting === 'ai-first') {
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
      estimated_minutes: parsed.minutes ?? r.estimated_minutes,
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
      estimated_minutes: parsed.minutes ?? r.estimated_minutes,
      category: r.category,
      urgency_score: r.urgency_score,
      tags: [...new Set([...t.tags, ...r.tags])],
      energy_level: r.energy_level ?? t.energy_level,
    }, { skipTodayCheck: true, history: { type: 'triaged', via: this.getSettings().ai.triageProvider ?? 'ai' } });
    if (r.recurrence && !t.recurrence) await this.suggestRepeat(t, r.recurrence, 'ai');
  }

  private async dropRefine(id: string) {
    const q = ((await this.db.kv.get<string[]>('refine')) ?? []).filter((x) => x !== id);
    await this.db.kv.set('refine', q);
  }

  /** Returns a result, null (model gave nothing usable) or undefined (try later). */
  private async llm(text: string): Promise<TriageResult | null | undefined> {
    for (;;) {
      const wait = this.pausedUntil - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      try {
        return await triageWithLlm(text, this.getSettings().ai);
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
    return this.createFromCapture(c, { estimated_minutes: minutes, category, urgency_score: parsed.urgency ?? 3, tags: parsed.tags }, 'manual', false);
  }

  private async taken(): Promise<Set<string>> {
    return new Set((await this.db.files.all()).filter((f) => !f.deleted).map((f) => f.path.toLowerCase()));
  }

  private async createFromCapture(c: Capture, triage: TriageResult, via: string, offlineEvent: boolean): Promise<Task | null> {
    const parsed = parseQuickAdd(c.raw);
    const project = parsed.someday ? INCUBATOR : (parsed.project ?? c.project);
    const built = buildTask(parsed.title, triage, { project, taken: await this.taken(), source: c.source, nameById: this.nameById() });
    if (!built) {
      await this.db.captures.remove(c.id);
      return null;
    }
    const t = built.task;
    // A time with no date means today ("call Sam at 3pm"); a repeat with no date starts at its first day.
    let due = c.due !== undefined ? c.due : (parsed.due_date ?? (parsed.time ? todayStr() : null));
    if (!due && parsed.recurrence) due = firstOn(parsed.recurrence, new Date());
    const event = !parsed.subjectDate && (looksLikeEvent(c.raw, { time: parsed.time, due_date: due }) || (offlineEvent && !!due && !!parsed.time));
    t.due_date = event || parsed.someday ? due : await this.fitToday(due, t.title);
    t.due_time = parsed.time;
    t.recurrence = parsed.recurrence;
    t.reminder = parsed.reminder;
    t.energy_level = triage.energy_level ?? null;
    if (parsed.starred) t.tags = [...new Set([...t.tags, IMPORTANT_TAG])];
    if (parsed.duration && parsed.duration !== t.estimated_minutes && parsed.time) t.notes = [t.notes, `Length: ${parsed.duration} min`].filter(Boolean).join('\n\n');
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
    if (before.title !== after.title || before.due_date !== after.due_date || before.due_time !== after.due_time || before.estimated_minutes !== after.estimated_minutes)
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
    await this.update(path, { due_date: todayStr() }, { skipTodayCheck: true, history: { type: 'today' } });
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
  async rollover(paths: string[], to: 'tomorrow' | 'backlog' | 'keep'): Promise<void> {
    if (to === 'keep') return;
    const d = new Date();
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
    await this.db.files.put({ path, content: serializeProjectMeta(meta), rev: prev?.rev ?? null, dirty: true, deleted: false, mtime: Date.now() });
    this.onChange();
  }

  async createProject(name: string): Promise<string> {
    const p = cleanProject(name);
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
    for (const f of await this.db.files.all()) {
      if (f.deleted || !f.path.toLowerCase().startsWith(folder.toLowerCase() + '/')) continue;
      await this.moveFile(f.path, `/_Archive/${project}${f.path.slice(folder.length)}`);
    }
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
      await this.db.files.put({ path, content: f.content, rev: (await this.db.files.get(path))?.rev ?? null, dirty: true, deleted: false, mtime: Date.now() });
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
    const prev = await this.db.files.get(path);
    const content = appendLine(prev && !prev.deleted ? prev.content : '', { ...e, dev: this.getSettings().deviceId });
    await this.db.files.put({ path, content, rev: prev?.rev ?? null, dirty: true, deleted: false, mtime: Date.now() });
  }

  async log(id: string): Promise<HistoryEvent[]> {
    const f = await this.db.files.get(historyPath(id));
    return f && !f.deleted ? parseLog(f.content) : [];
  }

  // ---------- file edits ----------

  private async writeTask(t: Task, history?: Omit<HistoryEvent, 't'>): Promise<void> {
    const prev = await this.db.files.get(t.path);
    await this.db.files.put({ path: t.path, content: serializeTask(t), rev: prev?.rev ?? null, dirty: true, deleted: false, mtime: Date.now() });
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
    if (!opts.skipTodayCheck && patch.due_date !== undefined && patch.due_date !== t.due_date) patch = { ...patch, due_date: await this.fitToday(patch.due_date, t.title, path) };
    const next: Task = { ...t, ...patch, tags: patch.tags ?? t.tags, subtasks: patch.subtasks ?? t.subtasks };
    const project = patch.project !== undefined ? cleanProject(patch.project) : t.project;
    if (project !== t.project) {
      const taken = await this.taken();
      next.path = uniquePath(project, this.nameById() ? next.id : next.title, taken);
      next.project = project;
      await this.markDeleted(path);
    }
    const fields = diffTask(t, next);
    const history = opts.history === false ? undefined : (opts.history ?? (project !== t.project ? { type: 'moved' as const, from: t.project, to: project } : Object.keys(fields).length ? { type: 'edited' as const, fields } : undefined));
    await this.writeTask(next, history);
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

  /** Done/undone. Done sets completed_at and, for repeating tasks, writes the next copy (A12.2). */
  async setStatus(path: string, status: Status, undo = true): Promise<Task | null> {
    const t = await this.get(path);
    if (!t || t.status === status) return t;
    const done = status === 'done';
    const next = await this.update(path, { status, completed_at: done ? new Date().toISOString() : null }, { skipTodayCheck: true, history: { type: done ? 'completed' : t.status === 'done' ? 'reopened' : 'status', from: t.status, to: status } });
    let copyPath: string | null = null;
    let copyContent: string | null = null;
    if (done && t.recurrence) {
      const nextDue = nextOccurrence(t.recurrence, t.due_date, new Date());
      if (nextDue) {
        const id = instanceId(t.id, nextDue);
        if (!(await this.byId(id))) {
          const folder = folderFor(t.project);
          const stem = this.nameById() ? id : `${fileStem(t.title.replace(/\s*\(\d{4}-\d{2}-\d{2}\)$/, ''))} (${nextDue})`;
          const taken = await this.taken();
          copyPath = `${folder}/${stem}.md`;
          for (let n = 2; taken.has(copyPath.toLowerCase()); n++) copyPath = `${folder}/${stem} ${n}.md`;
          let reminder = t.reminder ?? null;
          if (reminder && /^\d{4}-\d{2}-\d{2}T/.test(reminder) && t.due_date) {
            const shift = Date.parse(nextDue) - Date.parse(t.due_date);
            const r = new Date(new Date(reminder).getTime() + shift);
            reminder = `${r.getFullYear()}-${String(r.getMonth() + 1).padStart(2, '0')}-${String(r.getDate()).padStart(2, '0')}T${String(r.getHours()).padStart(2, '0')}:${String(r.getMinutes()).padStart(2, '0')}`;
          }
          const copy: Task = { ...t, id, path: copyPath, status: 'todo', due_date: nextDue, completed_at: null, reminder, subtasks: t.subtasks.map((s) => ({ ...s, done: false })) };
          copyContent = serializeTask(copy);
          await this.writeTask(copy, { type: 'created', via: 'recurrence' });
        }
      }
    }
    if (done) await this.checkHistoryPattern(t);
    if (undo && done) {
      showSnackbar({
        key: `done-${t.id}`,
        message: `Done: ${t.title}${copyPath ? ' · next one added' : ''}`,
        action: {
          label: 'Undo',
          run: async () => {
            const now = await this.get(path);
            if (now) await this.update(path, { status: t.status, completed_at: null }, { skipTodayCheck: true, history: { type: 'reopened' } });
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
    const subtasks = t.subtasks.map((s, i) => (i === index ? { ...s, done: !s.done, text: !s.done ? s.text.replace(/\s*⏳$/, '') : s.text } : s));
    await this.update(path, { subtasks });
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

  async snooze(path: string, minutes: number | 'tomorrow'): Promise<void> {
    const at = minutes === 'tomorrow' ? (() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 9, 0); })() : new Date(Date.now() + minutes * 60_000);
    const { absReminder } = await import('../core');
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

  /** A step becomes its own task; the step line becomes a [[link]] to it (A14). */
  async stepToTask(path: string, index: number): Promise<string | null> {
    const t = await this.get(path);
    const step = t?.subtasks[index];
    if (!t || !step) return null;
    const text = step.text.replace(/\s*⏳$/, '');
    const built = buildTask(text, classifyOffline(text, await this.learned()), { project: t.project, taken: await this.taken(), source: 'typed', nameById: this.nameById() });
    if (!built) return null;
    await this.writeTask({ ...built.task, status: step.done ? 'done' : 'todo' }, { type: 'created', via: `step of ${t.title}` });
    const subtasks = t.subtasks.map((s, i) => (i === index ? { ...s, text: `[[${built.task.title}]]` } : s));
    await this.update(path, { subtasks }, { skipTodayCheck: true });
    return built.task.path;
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
    const prev = await this.db.files.get(path);
    if (prev && prev.content === content) return;
    await this.db.files.put({ path, content, rev: prev?.rev ?? null, dirty: true, deleted: false, mtime: Date.now() });
    this.onChange();
  }

  /** "Make this a task" on a note. */
  async noteToTask(path: string): Promise<void> {
    const f = await this.db.files.get(path);
    if (!f) return;
    const t = parseTaskFile(path, f.content, newId);
    const g = classifyOffline(t.title, await this.learned());
    await this.writeTask({ ...t, ...g, status: 'todo', notes: t.notes }, { type: 'created', via: 'note' });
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
    await this.db.files.put({ path: TRASH_INDEX, content: JSON.stringify({ entries }, null, 1), rev: prev?.rev ?? null, dirty: true, deleted: false, mtime: Date.now() });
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
    const t = await this.get(path);
    const f = await this.db.files.get(path);
    if (!f) return;
    const binPath = await this.moveFile(path, `/${TRASH}${path}`);
    await this.writeTrashIndex([...(await this.trashIndex()).filter((e) => e.path.toLowerCase() !== binPath.toLowerCase()), { path: binPath, from: path, at: Date.now(), title: t?.title ?? path }]);
    if (t) {
      await this.appendHistory(t.id, { t: Date.now(), type: 'deleted', note: reason });
      void this.syncCalendar(t, null);
      await cardStore.remove(`ev-${t.id}`);
      await cardStore.remove(`rep-${t.id}`);
    }
    showSnackbar({ key: `del-${path}`, message: withUndo ? `${reason ?? 'Moved to bin'}: ${t?.title ?? ''}` : reason ?? 'Removed', action: withUndo ? { label: 'Undo', run: () => void this.restore(binPath) } : undefined });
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
    const taken = new Set(files.map((f) => f.path.toLowerCase()));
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
