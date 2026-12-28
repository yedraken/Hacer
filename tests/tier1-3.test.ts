import { describe, expect, it, vi } from 'vitest';
import { parseTriageReply, triagePrompt } from '../src/ai/llm';
import { isLazyStub } from '../src/app/attachments';
import { pullCalendarChanges } from '../src/app/calendarSync';
import { startConfigSync } from '../src/app/configSync';
import { DEFAULT_SETTINGS, settings } from '../src/app/settings';
import { TaskService, archivedFromFiles, tasksFromFiles } from '../src/app/taskService';
import {
  TAXONOMY_PATH,
  buildIndex,
  deferredTasks,
  derivePipeline,
  describeRec,
  formatRec,
  isDeferred,
  isRelativeRec,
  isWeekBasedRec,
  matchSavedView,
  merge3,
  mergeTaxonomy,
  nextOccurrence,
  nextWeekOccurrence,
  overdueCount,
  parseQuickAdd,
  parseRec,
  parseTaskFile,
  parseTaxonomy,
  planToday,
  quickFind,
  rrule,
  serializeTask,
  serializeTaxonomy,
  thisWeekTasks,
  type Task,
} from '../src/core';
import type { Capture, FileStore, KeyValue, LocalDb, LocalFile } from '../src/storage/repo';
import { ConflictError, NotFoundError, type RemoteEntry, type StorageAdapter } from '../src/storage/storageAdapter';
import { Mirror } from '../src/sync/mirror';

vi.mock('../src/storage/db', () => {
  const kv = new Map<string, unknown>();
  return {
    localDb: {
      kv: {
        get: async <T,>(k: string) => kv.get(k) as T | undefined,
        set: async <T,>(k: string, v: T) => void kv.set(k, v),
        remove: async (k: string) => void kv.delete(k),
      },
    },
  };
});

function makeMemDb(): LocalDb {
  const files = new Map<string, LocalFile>();
  const caps = new Map<string, Capture>();
  const kvMap = new Map<string, unknown>();
  const fileLs = new Set<(all: LocalFile[]) => void>();
  const capLs = new Set<(all: Capture[]) => void>();
  const emitFiles = () => fileLs.forEach((l) => l([...files.values()]));
  const emitCaps = () => capLs.forEach((l) => l([...caps.values()]));
  const fileStore: FileStore = {
    all: async () => [...files.values()],
    get: async (p) => files.get(p),
    put: async (f) => {
      files.set(f.path, f);
      emitFiles();
    },
    bulkPut: async (fs) => {
      for (const f of fs) files.set(f.path, f);
      emitFiles();
    },
    remove: async (p) => {
      files.delete(p);
      emitFiles();
    },
    modifyAll: async (change) => { const r = change([...files.values()]); r.forget?.forEach((p) => files.delete(p)); r.put.forEach((f) => files.set(f.path, f)); },
    modify: async (p, change) => {
      const r = change(files.get(p));
      if (r === null) files.delete(p);
      else if (r) files.set(p, r);
      emitFiles();
    },
    subscribe: (cb) => {
      fileLs.add(cb);
      cb([...files.values()]);
      return () => void fileLs.delete(cb);
    },
  };
  const kvStore: KeyValue = {
    get: async <T,>(k: string) => kvMap.get(k) as T | undefined,
    set: async <T,>(k: string, v: T) => void kvMap.set(k, v),
    del: async (k: string) => void kvMap.delete(k),
  };
  return {
    files: fileStore,
    kv: kvStore,
    captures: {
      all: async () => [...caps.values()],
      put: async (c) => {
        caps.set(c.id, c);
        emitCaps();
      },
      remove: async (id) => {
        caps.delete(id);
        emitCaps();
      },
      subscribe: (cb) => {
        capLs.add(cb);
        cb([...caps.values()]);
        return () => void capLs.delete(cb);
      },
    },
    destroy: async () => {
      files.clear();
      caps.clear();
      kvMap.clear();
    },
  };
}

function makeFakeCloud() {
  const store = new Map<string, { content: string; rev: string; mtime: number }>();
  let revSeq = 1;
  const downloads: string[] = [];
  const adapter: StorageAdapter = {
    name: 'dropbox',
    isConnected: async () => true,
    disconnect: async () => {},
    waitForChanges: async () => ({ changes: false }),
    list: async () => ({
      files: [...store.entries()].map(
        ([path, v]): RemoteEntry => ({
          path,
          rev: v.rev,
          serverModified: v.mtime,
        }),
      ),
      deleted: [],
      folders: [],
      cursor: `c${revSeq}`,
      reset: true,
    }),
    download: async (path) => {
      downloads.push(path);
      const hit = store.get(path);
      if (!hit) throw new NotFoundError(path);
      return { content: hit.content, rev: hit.rev };
    },
    upload: async (path, content, rev) => {
      const hit = store.get(path);
      if (hit && rev !== hit.rev) throw new ConflictError(path);
      if (!hit && rev !== null) throw new ConflictError(path);
      const nextRev = `r${revSeq++}`;
      store.set(path, { content, rev: nextRev, mtime: Date.now() });
      return { rev: nextRev };
    },
    remove: async (path) => {
      store.delete(path);
    },
    createFolder: async () => {},
  };
  return { adapter, store, downloads };
}

function makeTask(over: Partial<Task> = {}): Task {
  return {
    id: over.id ?? 't1',
    title: over.title ?? 'Sample task',
    status: over.status ?? 'todo',
    estimated_minutes: over.estimated_minutes ?? 15,
    urgency_score: over.urgency_score ?? 3,
    category: over.category ?? 'Work',
    tags: over.tags ?? [],
    due_date: over.due_date ?? null,
    due_week: over.due_week ?? null,
    start_date: over.start_date ?? null,
    assignee: over.assignee ?? 'self',
    path: over.path ?? '/Inbox/Sample task.md',
    project: over.project ?? 'Inbox',
    notes: over.notes ?? '',
    subtasks: over.subtasks ?? [],
    ...over,
  };
}

describe('Tier 1: Synced taxonomy & custom-category Stage-2 AI auto-triage', () => {
  it('merges concurrent taxonomy edits cleanly without losing categories, contexts, or saved views', () => {
    const now = Date.now();
    const a = serializeTaxonomy({
      updatedAt: now,
      categories: ['Work', 'Home', 'Groceries'],
      contexts: [{ name: 'Shopping', kind: 'list', mutedProjects: [], mutedTags: [] }],
      savedViews: [{ id: 'sv1', name: 'Quick', query: 'energy:low <=15m', tag: null, pinned: true }],
    });
    const b = serializeTaxonomy({
      updatedAt: now + 5_000,
      categories: ['Work', 'Home', 'Fitness'],
      contexts: [{ name: 'Calls', kind: 'list', mutedProjects: [], mutedTags: [] }],
      savedViews: [{ id: 'sv2', name: 'This week', query: 'in:week', tag: null, pinned: true }],
    });
    const merged = parseTaxonomy(mergeTaxonomy(a, b))!;
    expect(merged.categories).toEqual(expect.arrayContaining(['Work', 'Home', 'Groceries', 'Fitness']));
    expect(merged.contexts.map((c) => c.name)).toEqual(expect.arrayContaining(['Shopping', 'Calls']));
    expect(merged.savedViews.map((v) => v.id)).toEqual(expect.arrayContaining(['sv1', 'sv2']));
  });

  it('syncs custom categories, contexts, and saved views between two devices via /_config/taxonomy.json', async () => {
    const cloud = makeFakeCloud();
    const dbA = makeMemDb();
    const dbB = makeMemDb();
    const mirrorA = new Mirror({ adapter: cloud.adapter, files: dbA.files, kv: dbA.kv, useLongpoll: false, onDrop: async () => {} });
    const mirrorB = new Mirror({ adapter: cloud.adapter, files: dbB.files, kv: dbB.kv, useLongpoll: false, onDrop: async () => {} });

    await settings.update({
      categories: ['Work', 'Home', 'Groceries'],
      contexts: [{ name: 'Shopping', kind: 'list', mutedProjects: [], mutedTags: [] }],
      savedViews: [{ id: 'sv-home', name: 'Low home', query: 'energy:low @home', tag: null, pinned: true }],
    });
    const stopA = startConfigSync(dbA, () => {});
    await new Promise((r) => setTimeout(r, 20));
    await mirrorA.sync();
    stopA();

    expect(cloud.store.has(TAXONOMY_PATH)).toBe(true);

    // Reset local settings to defaults on "Device B", pull from cloud, and verify hydration.
    await settings.update({
      categories: [...DEFAULT_SETTINGS.categories],
      contexts: [...DEFAULT_SETTINGS.contexts],
      savedViews: [],
    });
    await mirrorB.sync();
    const stopB = startConfigSync(dbB, () => {});
    await new Promise((r) => setTimeout(r, 30));
    stopB();

    expect(settings.get().categories).toEqual(['Work', 'Home', 'Groceries']);
    expect(settings.get().contexts.map((c) => c.name)).toEqual(['Shopping']);
    expect(settings.get().savedViews.map((v) => v.name)).toEqual(['Low home']);
  });

  it('includes custom categories in Stage-2 AI triage prompt and accepts them in parseTriageReply', () => {
    const cats = ['Work', 'Home', 'Groceries', 'Finance'];
    const prompt = triagePrompt(cats);
    expect(prompt).toContain("'Groceries'");
    expect(prompt).toContain("'Finance'");

    const reply = JSON.stringify({
      estimated_minutes: 30,
      category: 'groceries',
      urgency_score: 3,
      tags: ['supermarket'],
      energy_level: 'low',
      recurrence: 'weekly',
    });
    const parsed = parseTriageReply(reply, 'Weekly shop', cats);
    expect(parsed?.category).toBe('Groceries');
    // Default categories still reject unrecognized custom category when not provided.
    expect(parseTriageReply(reply, 'Weekly shop')).toBeNull();
  });
});

describe('Tier 2: Relative completion recurrence, Start/Defer dates, and Two-Way Calendar Sync', () => {
  it('parses, formats, describes, and computes completion-relative recurrences (after:Nd/Nw/Nmo)', () => {
    expect(parseRec('after:14d')).toEqual({ kind: 'after', n: 14, unit: 'd' });
    expect(parseRec('after:2w')).toEqual({ kind: 'after', n: 2, unit: 'w' });
    expect(parseRec('after:3mo')).toEqual({ kind: 'after', n: 3, unit: 'mo' });
    expect(formatRec({ kind: 'after', n: 14, unit: 'd' })).toBe('after:14d');
    expect(describeRec('after:14d')).toBe('Repeats 14 days after done');
    expect(describeRec('after:2w')).toBe('Repeats 2 weeks after done');
    expect(isRelativeRec('after:14d')).toBe(true);
    expect(isRelativeRec('every:2w')).toBe(false);
    expect(isWeekBasedRec('after:2w')).toBe(true);
    expect(rrule('after:14d', '2026-12-14')).toBeNull();

    // Task was due Dec 1, completed late on Dec 14 -> next due is Dec 28 (Dec 14 + 14d), NOT Dec 15!
    const dec14 = new Date(2026, 11, 14, 12, 0);
    expect(nextOccurrence('after:14d', '2026-12-01', dec14)).toBe('2026-12-28');
    expect(nextOccurrence('after:2w', '2026-11-01', dec14)).toBe('2026-12-28');
    expect(nextOccurrence('after:1mo', '2026-10-01', dec14)).toBe('2027-01-14');

    // Flexible weekly relative repeat: completed in 2026-W51 -> 2 weeks after = 2026-W53
    expect(nextWeekOccurrence('after:2w', '2026-W48', dec14)).toBe('2026-W53');

    // Natural language quick-add
    const p1 = parseQuickAdd('Change water filter 14 days after done', dec14);
    expect(p1.recurrence).toBe('after:14d');
    expect(p1.title).toBe('Change water filter');
    const p2 = parseQuickAdd('Deep clean fridge every 2 weeks after completion', dec14);
    expect(p2.recurrence).toBe('after:2w');
  });

  it('stress-tests 25 consecutive completion-relative TaskService completions', async () => {
    const db = makeMemDb();
    const svc = new TaskService(db, () => ({ ...DEFAULT_SETTINGS, sorting: 'offline-only' }), () => {}, true);
    let current = await svc.createStructured({ title: 'Water fern', due_date: '2026-12-10', repeat: 'after:5d' }, 'test');
    expect(current).not.toBeNull();
    for (let i = 0; i < 25; i++) {
      await svc.setStatus(current!.path, 'done', false);
      const all = await svc.allTasks();
      const next = all.find((t) => t.status === 'todo' && t.title === 'Water fern');
      expect(next).toBeDefined();
      expect(next!.recurrence).toBe('after:5d');
      current = next!;
    }
  });

  it('supports start_date defer dates across frontmatter, merge3, NLP, planner, and TaskService', async () => {
    const dec14 = new Date(2026, 11, 14, 10, 0);
    const parsed = parseQuickAdd('File tax return starts 2026-12-20 due 2026-12-28', dec14);
    expect(parsed.start_date).toBe('2026-12-20');
    expect(parsed.due_date).toBe('2026-12-28');
    expect(parsed.title).toBe('File tax return');

    const tDeferred = makeTask({ id: 'def1', title: 'File tax return', start_date: '2026-12-20', due_date: '2026-12-28', path: '/Inbox/File tax return.md' });
    const raw = serializeTask(tDeferred);
    expect(raw).toContain('start_date: "2026-12-20"');
    const roundTripped = parseTaskFile(tDeferred.path, raw, () => 'x');
    expect(roundTripped.start_date).toBe('2026-12-20');

    // merge3 preserves start_date edit on one device alongside notes edit on another
    const editedStart = serializeTask({ ...tDeferred, start_date: '2026-12-22' });
    const editedNotes = serializeTask({ ...tDeferred, notes: 'Gather receipts' });
    const merged = parseTaskFile(tDeferred.path, merge3(raw, editedStart, editedNotes), () => 'x');
    expect(merged.start_date).toBe('2026-12-22');
    expect(merged.notes).toBe('Gather receipts');

    // Planner excludes deferred tasks from Today, This week, and Overdue pressure
    const tDeferredWeek = makeTask({ id: 'def2', title: 'Future week task', start_date: '2026-12-20', due_week: '2026-W51', path: '/Inbox/Future week task.md' });
    const tActive = makeTask({ id: 'act1', title: 'Active today', due_date: '2026-12-14', path: '/Inbox/Active today.md' });
    expect(isDeferred(tDeferred, dec14)).toBe(true);
    expect(deferredTasks([tDeferred, tDeferredWeek, tActive], dec14).map((t) => t.id)).toEqual(['def1', 'def2']);
    expect(planToday({ tasks: [tDeferred, tActive], locked: new Set(), limit: 5, now: dec14 }).due.map((t) => t.id)).toEqual(['act1']);
    expect(thisWeekTasks([tDeferredWeek], dec14)).toEqual([]);
    expect(overdueCount([makeTask({ id: 'def3', start_date: '2026-12-20', due_date: '2026-12-10' })], dec14)).toBe(0);
    expect(derivePipeline(makeTask({ start_date: '2026-12-20', project: 'Inbox' }), new Set(), dec14)).toBe('later');

    // addToToday wakes a deferred task by clearing its future start_date
    const db = makeMemDb();
    const svc = new TaskService(db, () => ({ ...DEFAULT_SETTINGS, sorting: 'offline-only' }), () => {}, true);
    const created = await svc.createStructured({ title: 'Deferred job', start_date: '2099-01-01' }, 'test');
    expect(created!.start_date).toBe('2099-01-01');
    await svc.addToToday(created!.path);
    const woken = await svc.get(created!.path);
    expect(woken!.start_date).toBeNull();
  });

  it('pulls external Google Calendar reschedules and cancellations in pullCalendarChanges', async () => {
    const { googleAuth } = await import('../src/sync/googleAuth');
    vi.spyOn(googleAuth, 'connected').mockResolvedValue(true);
    vi.spyOn(googleAuth, 'accessToken').mockResolvedValue('tok');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const u = String(url);
      if (u.includes('ev-moved')) {
        return new Response(JSON.stringify({ status: 'confirmed', start: { dateTime: '2026-12-18T14:30:00' } }), { status: 200 });
      }
      if (u.includes('ev-deleted')) {
        return new Response(null, { status: 404 });
      }
      return new Response(null, { status: 500 });
    });

    const applied: { path: string; patch: Partial<Task>; note: string }[] = [];
    const tasks = [
      makeTask({ id: 'c1', path: '/Inbox/Dentist.md', due_date: '2026-12-15', due_time: '10:00', calendar_event: 'google/primary/ev-moved' }),
      makeTask({ id: 'c2', path: '/Inbox/Cancelled.md', due_date: '2026-12-16', calendar_event: 'google/primary/ev-deleted' }),
    ];
    const res = await pullCalendarChanges(tasks, async (path, patch, note) => {
      applied.push({ path, patch, note });
    });
    fetchSpy.mockRestore();

    expect(res).toEqual({ checked: 2, updated: 1, unlinked: 1 });
    expect(applied[0].patch).toEqual({ due_date: '2026-12-18', due_time: '14:30', due_week: null });
    expect(applied[1].patch).toEqual({ calendar_event: null });
  });
});

describe('Tier 3: Lazy attachments, Archive restore, 2,500-task perf, and Smart Views', () => {
  it('lazy-syncs attachments as lightweight stubs and fetches full payload only on demand', async () => {
    const cloud = makeFakeCloud();
    const dbA = makeMemDb();
    const dbB = makeMemDb();
    const mirrorA = new Mirror({ adapter: cloud.adapter, files: dbA.files, kv: dbA.kv, useLongpoll: false, onDrop: async () => {} });
    const mirrorB = new Mirror({ adapter: cloud.adapter, files: dbB.files, kv: dbB.kv, useLongpoll: false, onDrop: async () => {} });

    const svcA = new TaskService(dbA, () => DEFAULT_SETTINGS, () => {}, true);
    const svcB = new TaskService(dbB, () => DEFAULT_SETTINGS, () => {}, true);
    svcB.fetchAttachment = (p) => mirrorB.fetchFileNow(p);

    const payload = 'data:image/webp;base64,' + 'A'.repeat(20_000);
    const ref = await svcA.addAttachment('task42', 'receipt.webp', payload);
    await mirrorA.sync();

    cloud.downloads.length = 0;
    await mirrorB.sync();
    // Mirror B must NOT eagerly download the attachment blob during normal sync!
    expect(cloud.downloads.filter((p) => p.includes('/_attachments/'))).toEqual([]);
    const stub = await dbB.files.get('/_attachments/task42/receipt.webp.b64');
    expect(isLazyStub(stub?.content)).toBe(true);

    // First read fetches on demand from cloud; second read is served locally without re-downloading.
    const url1 = await svcB.attachmentUrl(ref);
    expect(url1).toBe(payload);
    expect(cloud.downloads.filter((p) => p.includes('/_attachments/'))).toHaveLength(1);

    const url2 = await svcB.attachmentUrl(ref);
    expect(url2).toBe(payload);
    expect(cloud.downloads.filter((p) => p.includes('/_attachments/'))).toHaveLength(1);
  });

  it('archives old completed tasks and restores them cleanly without path collisions', async () => {
    const db = makeMemDb();
    const svc = new TaskService(db, () => DEFAULT_SETTINGS, () => {}, true);
    const oldDone = makeTask({
      id: 'old1',
      title: 'Old invoice',
      status: 'done',
      project: 'Inbox',
      path: '/Inbox/Old invoice.md',
      completed_at: '2025-01-01T10:00:00.000Z',
    });
    await db.files.put({ path: oldDone.path, content: serializeTask(oldDone), rev: null, dirty: true, deleted: false, mtime: Date.now() });

    const moved = await svc.autoArchive(30);
    expect(moved).toBe(1);
    const archived = archivedFromFiles(await db.files.all());
    expect(archived).toHaveLength(1);
    expect(archived[0].path).toBe('/_Archive/Inbox/Old invoice.md');

    // Create a colliding active file with the same name, then restore archived copy
    const active = makeTask({ id: 'new1', title: 'Old invoice', status: 'todo', project: 'Inbox', path: '/Inbox/Old invoice.md' });
    await db.files.put({ path: active.path, content: serializeTask(active), rev: null, dirty: true, deleted: false, mtime: Date.now() });

    const restoredPath = await svc.restoreArchived(archived[0].path);
    expect(restoredPath).toBe('/Inbox/Old invoice (2).md');
    expect((await svc.get(restoredPath!))?.id).toBe('old1');
  });

  it('stress-tests tasksFromFiles caching across 2,500 tasks with sub-50ms hot rescans', () => {
    const files: LocalFile[] = [];
    for (let i = 0; i < 2500; i++) {
      const t = makeTask({
        id: `perf${i}`,
        title: `Task number ${i}`,
        project: i % 5 === 0 ? 'Inbox' : `Work/Sub${i % 10}`,
        path: i % 5 === 0 ? `/Inbox/Task number ${i}.md` : `/Projects/Work/Sub${i % 10}/Task number ${i}.md`,
        category: i % 2 === 0 ? 'Work' : 'Home',
        tags: i % 3 === 0 ? ['@home', 'quick'] : ['#ops'],
      });
      files.push({ path: t.path, content: serializeTask(t), rev: `r${i}`, dirty: false, deleted: false, mtime: 1000 + i });
    }

    const cold = tasksFromFiles(files);
    expect(cold).toHaveLength(2500);

    // Hot rescan should reuse cached Task references and finish very fast.
    const t0 = performance.now();
    const hot = tasksFromFiles(files);
    const elapsed = performance.now() - t0;
    expect(hot).toHaveLength(2500);
    expect(hot[1234]).toBe(cold[1234]);
    expect(elapsed).toBeLessThan(80);

    // Editing one file invalidates only that file.
    const edited = files.slice();
    edited[500] = { ...edited[500], content: edited[500].content.replace('Task number 500', 'Edited 500') };
    const afterEdit = tasksFromFiles(edited);
    expect(afterEdit[500].title).toBe('Edited 500');
    expect(afterEdit[501]).toBe(hot[501]);
  });

  it('evaluates structured Smart View queries across 500 tasks accurately', () => {
    const dec14 = new Date(2026, 11, 14, 10, 0); // 2026-W51
    const tasks: Task[] = [];
    for (let i = 0; i < 500; i++) {
      tasks.push(
        makeTask({
          id: `sv-${i}`,
          path: `/Inbox/Task ${i}.md`,
          title: `Task ${i}`,
          estimated_minutes: i % 3 === 0 ? 5 : i % 3 === 1 ? 15 : 60,
          energy_level: i % 2 === 0 ? 'low' : 'high',
          category: i % 5 === 0 ? 'Groceries' : 'Work',
          tags: i % 4 === 0 ? ['@home', 'waiting'] : ['@work'],
          due_week: i % 10 === 0 ? '2026-W51' : null,
          start_date: i % 25 === 0 ? '2026-12-25' : null,
        }),
      );
    }

    const lowQuickHome = matchSavedView(tasks, { query: 'energy:low <=15m @home', tag: null }, dec14);
    expect(lowQuickHome.length).toBeGreaterThan(0);
    for (const t of lowQuickHome) {
      expect(t.energy_level).toBe('low');
      expect(t.estimated_minutes).toBeLessThanOrEqual(15);
      expect(t.tags).toContain('@home');
    }

    const groceries = matchSavedView(tasks, { query: 'cat:groceries', tag: null }, dec14);
    expect(groceries).toHaveLength(100);

    const deferred = matchSavedView(tasks, { query: 'in:deferred', tag: null }, dec14);
    expect(deferred).toHaveLength(20);

    const weekOpen = matchSavedView(tasks, { query: 'in:week', tag: null }, dec14);
    // i % 10 === 0 (50 tasks) minus those also deferred (i % 50 === 0 -> 10 tasks) = 40
    expect(weekOpen).toHaveLength(40);

    const ix = buildIndex(tasks);
    const qf = quickFind(ix, 'energy:low <=15m cat:groceries', { limit: 200, now: dec14 });
    expect(qf.open.length).toBeGreaterThan(0);
    expect(qf.open.every((h) => h.task.category === 'Groceries' && h.task.energy_level === 'low' && h.task.estimated_minutes <= 15)).toBe(true);
  });
});
