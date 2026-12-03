// Capture → triage → file (spec §3). Every input is saved as a capture first, so nothing
// typed, spoken, shared or dropped is lost while offline; the .md file is created once triage is done.
import { AiAuthError, AiNotConfiguredError, AiRateLimitError, AiUnavailableError, breakdownWithLlm, triageWithLlm } from '../ai/llm';
import { keyVault } from '../ai/keyVault';
import { isOnline } from '../adapters/platform';
import {
  DEFAULT_META,
  EVENT_TAG,
  INBOX,
  looksLikeEvent,
  withTime,
  byCreation,
  PROJECT_META_FILE,
  buildTask,
  metaPath,
  moveInOrder,
  parseProjectMeta,
  serializeProjectMeta,
  todayHasRoom,
  todayStr,
  cleanProject,
  newId,
  parseQuickAdd,
  parseTaskFile,
  serializeTask,
  stage1,
  uniquePath,
  type Category,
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
import { addToCalendar } from './calendarActions';
import { showSnackbar } from './events';
import type { AppSettings } from './settings';

const CONCURRENCY = 3;
const DEFAULTS: TriageResult = { estimated_minutes: 30, category: 'Admin', urgency_score: 3, tags: [] };

export type TaskPatch = Partial<Omit<TaskMeta, 'id'>> & { notes?: string; subtasks?: SubTask[]; project?: string };

/** Parse every task file. Cached by content so re-parsing on each change is cheap. */
const parseCache = new Map<string, Task>();
export function tasksFromFiles(files: LocalFile[]): Task[] {
  const out: Task[] = [];
  for (const f of files) {
    if (f.deleted || !f.path.toLowerCase().endsWith('.md') || f.path.toLowerCase().startsWith('/inbox_drops/')) continue;
    const key = f.path + '\u0000' + f.content;
    let t = parseCache.get(key);
    if (!t) {
      t = parseTaskFile(f.path, f.content, newId);
      parseCache.set(key, t);
    }
    out.push(t);
  }
  if (parseCache.size > 5000) parseCache.clear();
  return out;
}

/** Project settings files (spec §8: parallel / sequential). */
export function metasFromFiles(files: LocalFile[]): Record<string, ProjectMeta> {
  const out: Record<string, ProjectMeta> = {};
  for (const f of files) {
    if (f.deleted || !f.path.endsWith(`/${PROJECT_META_FILE}`)) continue;
    out[f.path.slice(1, -(PROJECT_META_FILE.length + 1))] = parseProjectMeta(f.content);
  }
  return out;
}

export interface CaptureResult {
  capture: Capture;
  /** Resolves with the created task, or null while it waits for triage (offline / no AI key). */
  done: Promise<Task | null>;
}

export class TaskService {
  private active = 0;
  private queue: (() => void)[] = [];
  private inFlight = new Map<string, Promise<Task | null>>();
  private pausedUntil = 0;

  constructor(
    private db: LocalDb,
    private getSettings: () => AppSettings,
    private onChange: () => void,
    /** false in secondary windows: they only save captures; the main window triages them. */
    private triageHere = true,
    /** True when synced files are encrypted: name files by id instead of title. */
    private nameById: () => boolean = () => false,
  ) {}

  // ---------- capture & triage ----------

  async capture(raw: string, source: Source, opts: { project?: string; snackbar?: boolean } = {}): Promise<CaptureResult | null> {
    if (!raw.trim()) return null;
    const c: Capture = { id: newId(), raw: raw.trim(), source, project: opts.project ?? INBOX, createdAt: Date.now() };
    await this.db.captures.put(c);
    const snack = opts.snackbar ?? true;
    const key = `cap-${c.id}`;
    const preview = parseQuickAdd(c.raw).title;
    if (snack) showSnackbar({ key, message: `Adding: ${preview} · triaging…` });
    const done = this.triage(c).then((t) => {
      if (snack) {
        if (t) showSnackbar({ key, message: `Added: ${t.title} · ${t.estimated_minutes} min`, action: { label: 'Undo', run: () => void this.remove(t.path, false) } });
        else showSnackbar({ key, message: `Saved: ${preview} · will triage when ${this.hasAi() ? 'online' : 'an AI key is added'}` });
      }
      return t;
    });
    return { capture: c, done };
  }

  hasAi(): boolean {
    const id = this.getSettings().ai.triageProvider;
    return !!id && keyVault.has(id);
  }

  /** Stage 1, else Stage 2. Leaves the capture waiting if Stage 2 can't run. */
  triage(c: Capture): Promise<Task | null> {
    if (!this.triageHere) return Promise.resolve(null);
    const existing = this.inFlight.get(c.id);
    if (existing) return existing;
    const p = this.runTriage(c).finally(() => this.inFlight.delete(c.id));
    this.inFlight.set(c.id, p);
    return p;
  }

  private async runTriage(c: Capture): Promise<Task | null> {
    {
      const parsed = parseQuickAdd(c.raw);
      const text = parsed.title;
      // Rules see the whole input (so "tonight" still raises urgency); the AI sees the clean title.
      let result: TriageResult | null = stage1(c.raw);
      if (!result) {
        if (!this.hasAi() || !isOnline()) return null;
        const fromLlm = await this.withSlot(() => this.llm(text));
        if (fromLlm === undefined) return null; // unavailable: keep waiting
        result = fromLlm;
      }
      const r = result ?? DEFAULTS;
      return this.createFromCapture(c, {
        estimated_minutes: parsed.minutes ?? r.estimated_minutes,
        category: r.category,
        urgency_score: parsed.urgency ?? r.urgency_score,
        tags: [...new Set([...parsed.tags, ...r.tags])],
      });
    }
  }

  /** Returns a result, null (model gave nothing usable → defaults) or undefined (try later). */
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

  /** Manual triage from the waiting list: counts as triage, creates the file. */
  async triageManually(c: Capture, minutes: Minutes, category: Category): Promise<Task | null> {
    const parsed = parseQuickAdd(c.raw);
    return this.createFromCapture(c, { estimated_minutes: minutes, category, urgency_score: parsed.urgency ?? 3, tags: parsed.tags });
  }

  private async createFromCapture(c: Capture, triage: TriageResult): Promise<Task | null> {
    const parsed = parseQuickAdd(c.raw);
    const taken = new Set((await this.db.files.all()).filter((f) => !f.deleted).map((f) => f.path.toLowerCase()));
    const built = buildTask(parsed.title, triage, { project: parsed.project ?? c.project, taken, source: c.source, nameById: this.nameById() });
    if (!built) {
      await this.db.captures.remove(c.id);
      return null;
    }
    // A time with no date means today ("call Sam at 3pm").
    const due = parsed.due_date ?? (parsed.time ? todayStr() : null);
    const event = looksLikeEvent(c.raw, { time: parsed.time, due_date: due });
    // Events keep their date even when Today is full: an appointment can't move to the backlog.
    built.task.due_date = event ? due : await this.fitToday(due, built.task.title);
    if (c.source === 'share' || c.source === 'drop') built.task.notes = c.raw !== parsed.title ? c.raw : '';
    built.task.notes = withTime(built.task.notes, parsed.time);
    const mode = this.getSettings().calendarMode;
    if (event && mode === 'auto') built.task.tags = [...new Set([...built.task.tags, EVENT_TAG])];
    await this.writeTask(built.task);
    await this.db.captures.remove(c.id);
    await this.appendToSequence(built.task.project, built.task.id);
    if (event && mode === 'ask') {
      const t = built.task;
      // Shown after the "Added" message so it isn't overwritten.
      setTimeout(() => showSnackbar({ key: `cal-${t.id}`, message: `“${t.title}” looks like an event.`, action: { label: 'Add to calendar', run: () => void addToCalendar(this, t.path) } }), 50);
    }
    return built.task;
  }

  /** Rename every task file to id-based (encryption on) or title-based (off) names. */
  async renameAll(byId: boolean): Promise<void> {
    const files = (await this.db.files.all()).filter((f) => !f.deleted && f.path.toLowerCase().endsWith('.md'));
    const taken = new Set(files.map((f) => f.path.toLowerCase()));
    for (const f of files) {
      const t = parseTaskFile(f.path, f.content, newId);
      const stem = f.path.split('/').pop()!.replace(/\.md$/i, '');
      const want = byId ? t.id : t.title;
      if (stem === want || stem.startsWith(`${want} (`)) {
        await this.db.files.put({ ...f, dirty: true, mtime: Date.now() }); // same name: re-upload (re-encrypt / decrypt)
        continue;
      }
      taken.delete(f.path.toLowerCase());
      const path = uniquePath(t.project, want, taken);
      taken.add(path.toLowerCase());
      await this.markDeleted(f.path);
      await this.db.files.put({ path, content: f.content, rev: null, dirty: true, deleted: false, mtime: Date.now() });
    }
    // Project settings files are re-uploaded too.
    for (const f of await this.db.files.all()) if (!f.deleted && f.path.endsWith('/_project.yaml')) await this.db.files.put({ ...f, dirty: true, mtime: Date.now() });
    this.onChange();
  }

  // ---------- Today + focus limit (spec §8) ----------

  private async allTasks(): Promise<Task[]> {
    return tasksFromFiles(await this.db.files.all());
  }

  /** A due date of today or earlier only sticks if Today has room; otherwise the task goes to the backlog. */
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
    const due = await this.fitToday(todayStr(), t.title, path);
    if (!due) return false;
    await this.update(path, { due_date: due }, { skipTodayCheck: true });
    return true;
  }

  // ---------- projects: parallel / sequential (spec §8) ----------

  async projectMeta(project: string): Promise<ProjectMeta> {
    const f = await this.db.files.get(metaPath(project));
    return f && !f.deleted ? parseProjectMeta(f.content) : { ...DEFAULT_META };
  }

  private async writeMeta(project: string, meta: ProjectMeta): Promise<void> {
    const path = metaPath(project);
    const prev = await this.db.files.get(path);
    await this.db.files.put({ path, content: serializeProjectMeta(meta), rev: prev?.rev ?? null, dirty: true, deleted: false, mtime: Date.now() });
    this.onChange();
  }

  async setProjectFlow(project: string, flow: ProjectFlow): Promise<void> {
    const meta = await this.projectMeta(project);
    const ids = (await this.allTasks()).filter((t) => t.project === project).sort(byCreation).map((t) => t.id);
    const order = flow === 'sequential' ? [...meta.order.filter((i) => ids.includes(i)), ...ids.filter((i) => !meta.order.includes(i))] : meta.order;
    await this.writeMeta(project, { flow, order });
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

  // ---------- AI breakdown (spec §7) ----------

  /** Appends 3–5 AI steps as "- [ ]" lines in the task's own file. */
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

  // ---------- file edits ----------

  private async writeTask(t: Task): Promise<void> {
    const prev = await this.db.files.get(t.path);
    await this.db.files.put({ path: t.path, content: serializeTask(t), rev: prev?.rev ?? null, dirty: true, deleted: false, mtime: Date.now() });
    this.onChange();
  }

  async get(path: string): Promise<Task | null> {
    const f = await this.db.files.get(path);
    return f && !f.deleted ? parseTaskFile(f.path, f.content, newId) : null;
  }

  /** Rewrite the YAML (and body). Changing project moves the file to that folder. */
  async update(path: string, patch: TaskPatch, opts: { skipTodayCheck?: boolean } = {}): Promise<Task | null> {
    const t = await this.get(path);
    if (!t) return null;
    if (!opts.skipTodayCheck && patch.due_date !== undefined && patch.due_date !== t.due_date) {
      patch = { ...patch, due_date: await this.fitToday(patch.due_date, t.title, path) };
    }
    const next: Task = { ...t, ...patch, tags: patch.tags ?? t.tags, subtasks: patch.subtasks ?? t.subtasks };
    const project = patch.project !== undefined ? cleanProject(patch.project) : t.project;
    if (project !== t.project) {
      const taken = new Set((await this.db.files.all()).filter((f) => !f.deleted).map((f) => f.path.toLowerCase()));
      next.path = uniquePath(project, this.nameById() ? next.id : next.title, taken);
      next.project = project;
      await this.markDeleted(path);
    }
    await this.writeTask(next);
    return next;
  }

  async setStatus(path: string, status: Status, undo = true): Promise<void> {
    const t = await this.get(path);
    if (!t || t.status === status) return;
    await this.update(path, { status });
    if (undo && status === 'done') showSnackbar({ key: `done-${t.id}`, message: `Done: ${t.title}`, action: { label: 'Undo', run: () => void this.update(path, { status: t.status }) } });
  }

  async toggleSubtask(path: string, index: number): Promise<void> {
    const t = await this.get(path);
    if (!t || !t.subtasks[index]) return;
    const subtasks = t.subtasks.map((s, i) => (i === index ? { ...s, done: !s.done } : s));
    await this.update(path, { subtasks });
  }

  private async markDeleted(path: string): Promise<LocalFile | null> {
    const f = await this.db.files.get(path);
    if (!f) return null;
    if (!f.rev) await this.db.files.remove(path); // never uploaded: just forget it
    else await this.db.files.put({ ...f, deleted: true, dirty: false, mtime: Date.now() });
    this.onChange();
    return f;
  }

  async remove(path: string, withUndo = true): Promise<void> {
    const f = await this.markDeleted(path);
    if (!f) return;
    const title = parseTaskFile(f.path, f.content, newId).title;
    showSnackbar({
      key: `del-${path}`,
      message: withUndo ? `Deleted: ${title}` : 'Removed',
      action: withUndo ? { label: 'Undo', run: () => void this.db.files.put({ ...f, deleted: false, dirty: true, mtime: Date.now() }).then(this.onChange) } : undefined,
    });
  }
}
