// "Undo later": every change made on this device (by you, the assistant, an import, a widget tap…)
// is recorded as before/after file snapshots, grouped into actions. Any action in the list can be
// undone later, not just the last one. Kept on this device only (local kv), newest 100 actions.
// Changes arriving from other devices through sync aren't recorded (they don't pass through here).
import { isGoalPath, merge3 } from '../core';
import type { FileStore, KeyValue, LocalFile } from '../storage/repo';

export interface UndoItem {
  path: string;
  before: string | null;
  after: string | null;
}
export interface UndoEntry {
  id: string;
  t: number;
  items: UndoItem[];
  undone?: boolean;
  /** Set on entries that are themselves an undo. */
  undoOf?: string;
}

const KEY = 'undoHistory';
const MAX = 100;
const GROUP_MS = 600;
const SKIP = /^\/(_history|_attachments|private_notes)\//i;

let kv: KeyValue | null = null;
let entries: UndoEntry[] = [];
let loaded: Promise<void> | null = null;
let current: UndoEntry | null = null;
let currentAt = 0;
let marking: string | null = null;
const ls = new Set<() => void>();
const emit = () => ls.forEach((l) => l());
let saveTimer: ReturnType<typeof setTimeout> | null = null;
const save = () => {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void kv?.set(KEY, entries.slice(0, MAX)), 300);
};

function record(path: string, before: string | null, after: string | null) {
  if (SKIP.test(path) || before === after) return;
  const now = Date.now();
  if (!current || now - currentAt > GROUP_MS || (marking && current.undoOf !== marking)) {
    current = { id: Math.random().toString(36).slice(2, 10), t: now, items: [], ...(marking ? { undoOf: marking } : {}) };
    entries = [current, ...entries].slice(0, MAX);
  }
  currentAt = now;
  const same = current.items.find((i) => i.path === path);
  if (same) same.after = after;
  else current.items.push({ path, before, after });
  // A change that ends where it started (e.g. moved and moved back) isn't worth listing.
  current.items = current.items.filter((i) => i.before !== i.after);
  if (!current.items.length) {
    entries = entries.filter((e) => e !== current);
    current = null;
  }
  save();
  emit();
}

/** Wrap the task service's file store so its writes are recorded (sync uses the raw store). */
export function recordingStore(files: FileStore, store: KeyValue): FileStore {
  kv = store;
  if (!loaded) loaded = store.get<UndoEntry[]>(KEY).then((e) => void ((entries = e ?? []), emit()));
  return observeWrites(files, record);
}

function observeWrites(files: FileStore, record: (path: string, before: string | null, after: string | null) => void): FileStore {
  const live = (f: LocalFile | undefined | null) => (f && !f.deleted ? f.content : null);
  return {
    ...files,
    all: () => files.all(),
    get: (p) => files.get(p),
    subscribe: (l) => files.subscribe(l),
    async bulkPut(fs) {
      for (const f of fs) await this.put(f);
    },
    async modify(path, change) {
      let before: string | null = null;
      let after: string | null = null;
      await files.modify(path, (now) => {
        const next = change(now);
        before = live(now);
        after = next === undefined ? before : live(next);
        return next;
      });
      record(path, before, after);
    },
    async put(f) {
      const before = live(await files.get(f.path));
      await files.put(f);
      record(f.path, before, f.deleted ? null : f.content);
    },
    async remove(p) {
      const before = live(await files.get(p));
      await files.remove(p);
      record(p, before, null);
    },
  } as FileStore;
}

// Capture only writes made through this batch. A sync or another window can
// insert files at any point, and none of those belong to this Undo.
export function batchStore(files: FileStore) {
  const edits = new Map<string, UndoItem>();
  const scoped = observeWrites(files, (path, before, after) => {
    if (SKIP.test(path) || before === after) return;
    const first = edits.get(path);
    if (first) first.after = after;
    else edits.set(path, { path, before, after });
  });
  const undo = async () => {
    let restored = false;
    await files.modifyAll((now) => {
      const current = new Map(now.map((f) => [f.path, f]));
      const put: LocalFile[] = [];
      const forget: string[] = [];
      for (const { path, before, after } of edits.values()) {
        if (before === after) continue;
        const f = current.get(path);
        // A move touches two paths. Do not partially undo it or replace later edits.
        if ((f && !f.deleted ? f.content : null) !== after) return { put: [] };
        if (before !== null) put.push({ ...f, path, rev: f?.rev ?? null, content: before, dirty: true, deleted: false, mtime: Date.now() });
        else if (f?.rev) put.push({ ...f, deleted: true, dirty: false, mtime: Date.now() });
        else forget.push(path);
      }
      restored = true;
      return { put, forget };
    });
    return restored;
  };
  return { scoped, undo };
}

export const undoHistory = {
  entries: () => entries,
  subscribe(l: () => void) {
    ls.add(l);
    return () => void ls.delete(l);
  },
  /** Start a fresh action (so two quick, separate actions don't merge). */
  cut() {
    current = null;
  },
  /** Put the files back as they were before this action. Returns paths changed since (overwritten anyway). */
  async undo(id: string, restore: (path: string, content: string | null) => Promise<void>, read: (path: string) => Promise<string | null>): Promise<{ ok: boolean; changedSince: number }> {
    const e = entries.find((x) => x.id === id);
    if (!e || e.undone) return { ok: false, changedSince: 0 };
    let changedSince = 0;
    current = null;
    marking = e.id;
    try {
      for (const i of [...e.items].reverse()) {
        const now = await read(i.path);
        // A goal's log keeps growing: take back just this change, not everything written after it.
        if (now !== null && now !== i.after && i.before !== null && i.after !== null && isGoalPath(i.path)) {
          await restore(i.path, merge3(i.after, now, i.before));
          continue;
        }
        if (now !== i.after) changedSince++;
        await restore(i.path, i.before);
      }
    } finally {
      marking = null;
      current = null;
    }
    e.undone = true;
    save();
    emit();
    return { ok: true, changedSince };
  },
  async clear() {
    entries = [];
    current = null;
    await kv?.set(KEY, []);
    emit();
  },
};

const titleOf = (content: string | null) => (content ? /^title:\s*["']?(.+?)["']?\s*$/m.exec(content)?.[1] ?? null : null);
const nameOf = (path: string) => (/\/_goal\.md$/i.test(path) ? `${path.split('/').at(-2)} (goal)` : path.split('/').pop()!.replace(/\.md$/i, ''));
const doneOf = (content: string | null) => !!content && /^status:\s*["']?done["']?\s*$/m.test(content);

/** "Completed “Call Ana”", "Deleted “Report”", "Changed 3 tasks". */
export function describeEntry(e: UndoEntry): string {
  if (e.undoOf) return 'Undo';
  const md = e.items.filter((i) => i.path.toLowerCase().endsWith('.md'));
  const items = md.length ? md : e.items;
  const tasks = new Map<string, UndoItem[]>();
  for (const i of items) {
    const key = titleOf(i.after) ?? titleOf(i.before) ?? nameOf(i.path);
    tasks.set(key, [...(tasks.get(key) ?? []), i]);
  }
  if (tasks.size !== 1) {
    const added = items.filter((i) => i.before === null).length;
    return added === items.length ? `Added ${items.length} tasks` : `Changed ${tasks.size} items`;
  }
  const [title, its] = [...tasks.entries()][0];
  const q = `“${title}”`;
  const created = its.find((i) => i.before === null);
  const gone = its.find((i) => i.after === null);
  if (created && gone) return /\/_trash\//i.test(created.path) ? `Deleted ${q}` : /\/_trash\//i.test(gone.path) ? `Restored ${q}` : `Moved ${q}`;
  if (created) return `Added ${q}`;
  if (gone) return `Deleted ${q}`;
  const i = its[0];
  if (!doneOf(i.before) && doneOf(i.after)) return `Completed ${q}`;
  if (doneOf(i.before) && !doneOf(i.after)) return `Reopened ${q}`;
  return `Edited ${q}`;
}
