// Tests for subtask completion guards, auto-complete/reopen, and stepToTask bidirectional sync.
import { onSnackbar } from '../src/app/events';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/app/settings';
import { TaskService } from '../src/app/taskService';
import { parseTaskFile, serializeTask } from '../src/core';
import type { Capture, CaptureStore, FileStore, KeyValue, LocalDb, LocalFile } from '../src/storage/repo';

function makeDb(): LocalDb {
  const files = new Map<string, LocalFile>();
  const captures = new Map<string, Capture>();
  const kv = new Map<string, unknown>();
  const fileStore: FileStore = {
    all: async () => [...files.values()],
    get: async (p) => files.get(p),
    put: async (f) => void files.set(f.path, f),
    bulkPut: async (fs) => fs.forEach((f) => files.set(f.path, f)),
    remove: async (p) => void files.delete(p),
    modifyAll: async (change) => { const r = change([...files.values()]); r.forget?.forEach((p) => files.delete(p)); r.put.forEach((f) => files.set(f.path, f)); },
    modify: async (p, change) => { const r = change(files.get(p)); if (r === null) files.delete(p); else if (r) files.set(p, r); },
    subscribe: () => () => {},
  };
  const captureStore: CaptureStore = {
    all: async () => [...captures.values()],
    put: async (c) => void captures.set(c.id, c),
    remove: async (id) => void captures.delete(id),
    subscribe: () => () => {},
  };
  const kvStore: KeyValue = {
    get: async <T,>(k: string) => kv.get(k) as T,
    set: async (k, v) => void kv.set(k, v),
    del: async (k) => void kv.delete(k),
  };
  return { files: fileStore, captures: captureStore, kv: kvStore, destroy: async () => void files.clear() };
}

function makeService() {
  const db = makeDb();
  const svc = new TaskService(db, () => ({ ...DEFAULT_SETTINGS, sorting: 'offline-only' }), () => {}, true, () => false);
  return { db, svc };
}

async function seedTask(
  db: LocalDb,
  path: string,
  title: string,
  extra: Partial<ReturnType<typeof parseTaskFile>> = {},
) {
  const base = parseTaskFile(path, '', () => title.toLowerCase().replace(/\s+/g, '-'));
  const t = { ...base, title, notes: '', subtasks: [], ...extra };
  await db.files.put({ path, content: serializeTask(t), rev: null, dirty: false, deleted: false, mtime: Date.now() });
  return t;
}

describe('subtasks & stepToTask', () => {
  it('blocks completing a task with unfinished subtasks unless completeSubtasks is set', async () => {
    const { db, svc } = makeService();
    await seedTask(db, '/Inbox/Laundry.md', 'Laundry', {
      due_date: '2026-12-05',
      subtasks: [
        { text: 'Sort clothes', done: true },
        { text: 'Wash whites', done: false },
        { text: 'Fold', done: false },
      ],
    });

    const blocked = await svc.setStatus('/Inbox/Laundry.md', 'done');
    expect(blocked?.status).toBe('todo');
    expect((await svc.get('/Inbox/Laundry.md'))?.status).toBe('todo');

    const forced = await svc.setStatus('/Inbox/Laundry.md', 'done', true, { completeSubtasks: true });
    expect(forced?.status).toBe('done');
    expect((await svc.get('/Inbox/Laundry.md'))?.subtasks.every((s) => s.done)).toBe(true);
  });

  it('auto-completes parent when last subtask is ticked and reopens parent if a subtask is unticked', async () => {
    const { db, svc } = makeService();
    await seedTask(db, '/Inbox/Laundry.md', 'Laundry', {
      subtasks: [
        { text: 'Wash', done: true },
        { text: 'Dry', done: false },
      ],
    });

    await svc.toggleSubtask('/Inbox/Laundry.md', 1);
    const done = await svc.get('/Inbox/Laundry.md');
    expect(done?.subtasks.every((s) => s.done)).toBe(true);
    expect(done?.status).toBe('done');

    await svc.toggleSubtask('/Inbox/Laundry.md', 0);
    const reopened = await svc.get('/Inbox/Laundry.md');
    expect(reopened?.status).toBe('todo');
    expect(reopened?.subtasks[0].done).toBe(false);
  });

  it('stepToTask inherits due date, project, and @contexts, avoids duplicates, and syncs completion both ways', async () => {
    const { db, svc } = makeService();
    await seedTask(db, '/Projects/Home/Laundry.md', 'Laundry', {
      project: 'Home',
      due_date: '2026-12-05',
      tags: ['@home', 'chores'],
      subtasks: [
        { text: 'Wash whites', done: false },
        { text: 'Put away', done: false },
      ],
    });

    const childPath = await svc.stepToTask('/Projects/Home/Laundry.md', 0);
    expect(childPath).toBeTruthy();

    const child = await svc.get(childPath!);
    expect(child?.title).toBe('Wash whites');
    expect(child?.project).toBe('Home');
    expect(child?.due_date).toBe('2026-12-05');
    expect(child?.tags).toContain('@home');
    expect(child?.notes).toContain('[[Laundry]]');

    // Parent step became a [[Wash whites]] link
    const parent = await svc.get('/Projects/Home/Laundry.md');
    expect(parent?.subtasks[0].text).toBe('[[Wash whites]]');

    // Calling stepToTask again returns the existing task instead of duplicating
    const again = await svc.stepToTask('/Projects/Home/Laundry.md', 0);
    expect(again).toBe(childPath);

    // Completing the child task ticks the parent step automatically
    await svc.setStatus(childPath!, 'done');
    expect((await svc.get('/Projects/Home/Laundry.md'))?.subtasks[0].done).toBe(true);

    // Unticking the parent step reopens the child task automatically
    await svc.toggleSubtask('/Projects/Home/Laundry.md', 0);
    expect((await svc.get(childPath!))?.status).toBe('todo');
  });
});

describe('Task saves and repeats', () => {
  const path = '/Inbox/Report.md';

  it('keeps both edits when typing and completing at the same time', async () => {
    const { db, svc } = makeService();
    await seedTask(db, path, 'Report');
    await Promise.all([svc.update(path, { status: 'done' }), svc.update(path, { notes: 'Final draft' })]);
    expect(await svc.get(path)).toMatchObject({ status: 'done', notes: 'Final draft' });
  });

  it('does not lose either history entry when two changes finish together', async () => {
    const { svc } = makeService();
    await Promise.all([1, 2].map((t) => svc.appendHistory('report', { t, type: 'edited', note: String(t) })));
    expect((await svc.log('report')).map((e) => e.note).sort()).toEqual(['1', '2']);
  });

  it('Undo removes the untouched repeat even if its pipeline changed, and does not reuse the calendar link', async () => {
    const { db, svc } = makeService();
    await seedTask(db, path, 'Report', { recurrence: 'daily', due_date: '2020-01-01', pipeline_state: 'today', calendar_event: 'original-event' });
    let undo: (() => void) | undefined;
    const off = onSnackbar((e) => { if (e.key?.startsWith('done-')) undo = e.action?.run; });
    try {
      await svc.setStatus(path, 'done');
      const copy = (await svc.allTasks()).find((t) => t.path !== path)!;
      const ref = copy.calendar_event;
      await undo!();
      expect((await svc.allTasks()).map((t) => t.path)).toEqual([path]);
      expect(ref).toBeNull();
    } finally { off(); }
  });

  it('does not revive a deleted note or overwrite a task with a late autosave', async () => {
    const { db, svc } = makeService();
    const note = await svc.createNote('Inbox', 'Draft');
    await db.files.remove(note);
    await svc.saveNote(note, 'late');
    expect(await db.files.get(note)).toBeUndefined();
    await seedTask(db, path, 'Report');
    await svc.saveNote(path, 'late');
    expect((await svc.get(path))?.title).toBe('Report');
  });
});

it('converts the latest note draft to a single task at the same path', async () => {
  const { db, svc } = makeService();
  const path = await svc.createNote('Inbox', 'Original');
  await svc.saveNote(path, '# Updated title\n\nLast words');
  await svc.noteToTask(path);
  expect((await svc.get(path))?.title).toBe('Updated title');
  expect((await svc.get(path))?.notes).toContain('Last words');
  expect((await db.files.all()).filter((f) => f.path.startsWith('/Inbox/'))).toHaveLength(1);
});

describe('Batch Undo', () => {
  it('undoes moves without deleting unrelated files arriving from sync', async () => {
    const { db, svc } = makeService();
    const task = await seedTask(db, '/Inbox/A.md', 'A');
    const undo = await svc.runBatch([task], async (service, t) => {
      await service.update(t.path, { project: 'Work' });
      await seedTask(db, '/Inbox/Synced.md', 'Synced');
    });
    expect(await undo()).toBe(true);
    expect((await svc.allTasks()).map((t) => t.path).sort()).toEqual(['/Inbox/A.md', '/Inbox/Synced.md']);
  });

  it('does not partially undo a batch if one task was subsequently edited', async () => {
    const { db, svc } = makeService();
    const a = await seedTask(db, '/Inbox/A.md', 'A');
    const b = await seedTask(db, '/Inbox/B.md', 'B');
    const undo = await svc.runBatch([a, b], async (service, t) => {
      await service.update(t.path, { category: 'Work' });
    });
    await svc.update(b.path, { notes: 'later' });
    expect(await undo()).toBe(false);
    expect((await svc.get(a.path))?.category).toBe('Work');
    expect((await svc.get(b.path))?.notes).toBe('later');
  });
});

it('uses the time a queued notification was tapped, including across midnight', async () => {
  const { db, svc } = makeService();
  const { path } = await seedTask(db, '/Inbox/Read.md', 'Read');
  const pressed = new Date(2026, 11, 8, 23, 57);
  await svc.snooze(path, 10, pressed);
  expect((await svc.get(path))?.reminder).toBe('2026-12-09T00:07');
  await svc.snooze(path, 'tomorrow', pressed);
  expect((await svc.get(path))?.reminder).toBe('2026-12-09T09:00');
  await svc.rollover([path], 'tomorrow', pressed);
  expect((await svc.get(path))?.due_date).toBe('2026-12-09');
});
