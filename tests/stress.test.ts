// Stress tests for "I made one task and got two". Every way a capture turns into a task can fire
// more than once at the same moment: the capture itself, "retry waiting" (focus, online, settings,
// the capture list changing), manual sorting in the Inbox, and a second window or a second copy of
// the app sharing the same database. However they overlap, one capture must make one task.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type AppSettings } from '../src/app/settings';
import { TaskService, withLock } from '../src/app/taskService';
import type { TriageResult } from '../src/core';
import type { Capture, CaptureStore, FileStore, KeyValue, LocalDb, LocalFile } from '../src/storage/repo';

// Suggestion cards live in IndexedDB, which tests don't have.
vi.mock('../src/app/cards', () => ({ cardStore: { add: async () => undefined, remove: async () => undefined } }));

/** An in-memory database with the small random delays a real one has, so work interleaves. */
function makeDb(jitter = 2): LocalDb {
  const files = new Map<string, LocalFile>();
  const captures = new Map<string, Capture>();
  const kv = new Map<string, unknown>();
  const wait = () => new Promise((r) => setTimeout(r, Math.random() * jitter));
  const fileStore: FileStore = {
    all: async () => (await wait(), [...files.values()]),
    get: async (p) => (await wait(), files.get(p)),
    put: async (f) => (await wait(), void files.set(f.path, f)),
    bulkPut: async (fs) => (await wait(), fs.forEach((f) => files.set(f.path, f))),
    remove: async (p) => (await wait(), void files.delete(p)),
    modifyAll: async (change) => { const r = change([...files.values()]); r.forget?.forEach((p) => files.delete(p)); r.put.forEach((f) => files.set(f.path, f)); },
    modify: async (p, change) => { const r = change(files.get(p)); if (r === null) files.delete(p); else if (r) files.set(p, r); },
    subscribe: () => () => {},
  };
  const captureStore: CaptureStore = {
    all: async () => (await wait(), [...captures.values()]),
    put: async (c) => (await wait(), void captures.set(c.id, c)),
    remove: async (id) => (await wait(), void captures.delete(id)),
    subscribe: () => () => {},
  };
  const kvStore: KeyValue = {
    get: async <T,>(k: string) => (await wait(), kv.get(k) as T),
    set: async (k, v) => (await wait(), void kv.set(k, v)),
    del: async (k) => (await wait(), void kv.delete(k)),
  };
  return { files: fileStore, captures: captureStore, kv: kvStore, destroy: async () => void files.clear() };
}

const AI: TriageResult = { estimated_minutes: 60, category: 'Work', urgency_score: 4, tags: [], energy_level: 'high' };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One copy of the app: its own TaskService over the shared database, with an AI that takes a while. */
class AppCopy extends TaskService {
  aiCalls = 0;
  constructor(
    db: LocalDb,
    private sorting: AppSettings['sorting'],
    private aiMs: () => number = () => 5 + Math.random() * 20,
  ) {
    super(db, () => ({ ...DEFAULT_SETTINGS, sorting, calendarMode: 'off', quickDo: false }), () => {}, true, () => false);
  }
  hasAi(): boolean {
    return this.sorting !== 'offline-only';
  }
  protected async llm(): Promise<TriageResult | null | undefined> {
    this.aiCalls++;
    await sleep(this.aiMs());
    return AI;
  }
}

async function openTasks(db: LocalDb) {
  const { tasksFromFiles } = await import('../src/app/taskService');
  return tasksFromFiles(await db.files.all()).filter((t) => t.status !== 'done');
}

/** Waits until no capture is waiting and background work (AI refinement) has finished. */
async function settle(db: LocalDb, copies: TaskService[]) {
  for (let i = 0; i < 200; i++) {
    if (!(await db.captures.all()).length) break;
    await Promise.all(copies.map((c) => c.retryWaiting()));
    await sleep(5);
  }
  await sleep(80);
}

const titles = (n: number) => Array.from({ length: n }, (_, i) => `Stress task number ${i + 1} for the review`);

beforeEach(() => {
  // AI triage only runs online; Node has no navigator.onLine.
  vi.stubGlobal('navigator', { onLine: true });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('stress: one capture makes one task', () => {
  for (const sorting of ['ai-first', 'offline-first', 'offline-only'] as const) {
    it(`two copies of the app, retry storms, 120 captures (${sorting})`, async () => {
      const db = makeDb();
      const a = new AppCopy(db, sorting);
      const b = new AppCopy(db, sorting);
      const work: Promise<unknown>[] = [];
      for (const t of titles(120)) {
        const r = await a.capture(t, 'typed', { snackbar: false });
        work.push(r!.done);
        // The other copy hears about every new capture, and both get focus/online/settings retries.
        work.push(b.retryWaiting(), a.retryWaiting());
        if (Math.random() < 0.3) work.push(b.retryWaiting());
      }
      await Promise.all(work);
      await settle(db, [a, b]);
      const open = await openTasks(db);
      expect(open).toHaveLength(120);
      expect(new Set(open.map((t) => t.title)).size).toBe(120);
      expect(await db.captures.all()).toHaveLength(0);
      if (sorting === 'ai-first') {
        expect(open.every((t) => t.estimated_minutes === 60)).toBe(true);
        // Each capture is sent to the AI once, not once per copy.
        expect(a.aiCalls + b.aiCalls).toBe(120);
      }
    }, 60_000);
  }

  it('the screenshot case: slow AI in one copy, offline guess in the other', async () => {
    const db = makeDb();
    const typedHere = new AppCopy(db, 'ai-first', () => 150);
    const inTray = new AppCopy(db, 'offline-only');
    const r = await typedHere.capture('Daily please ensure you put work towards the systematic review', 'typed', { snackbar: false });
    const both = [r!.done, inTray.retryWaiting()];
    await sleep(20);
    both.push(inTray.retryWaiting(), typedHere.retryWaiting());
    await Promise.all(both);
    await settle(db, [typedHere, inTray]);
    const open = await openTasks(db);
    expect(open).toHaveLength(1);
  });

  it('sorting a waiting capture by hand while the AI is still answering', async () => {
    const db = makeDb();
    const app = new AppCopy(db, 'ai-first', () => 100);
    const r = await app.capture('Write the methods section draft', 'typed', { snackbar: false });
    await sleep(10);
    const manual = app.triageManually(r!.capture, 15, 'Admin');
    const [fromAi, byHand] = await Promise.all([r!.done, manual]);
    const open = await openTasks(db);
    expect(open).toHaveLength(1);
    expect(fromAi?.id ?? byHand?.id).toBe(open[0].id);
    expect(fromAi && byHand).toBeFalsy(); // only one of them made it
  });

  it('a capture discarded while the AI is answering makes nothing', async () => {
    const db = makeDb();
    const app = new AppCopy(db, 'ai-first', () => 80);
    const r = await app.capture('Book the venue for the conference', 'typed', { snackbar: false });
    await sleep(10);
    await app.discardCapture(r!.capture.id);
    expect(await r!.done).toBeNull();
    await settle(db, [app]);
    expect(await openTasks(db)).toHaveLength(0);
  });

  it('typing the same thing twice on purpose still makes two tasks', async () => {
    const db = makeDb();
    const app = new AppCopy(db, 'offline-first');
    await Promise.all([(await app.capture('Call the dentist', 'typed', { snackbar: false }))!.done, (await app.capture('Call the dentist', 'typed', { snackbar: false }))!.done]);
    await settle(db, [app]);
    expect(await openTasks(db)).toHaveLength(2);
  });

  it('300 captures at once from three windows, nothing lost or doubled', async () => {
    const db = makeDb(1);
    const copies = [new AppCopy(db, 'offline-first', () => Math.random() * 5), new AppCopy(db, 'offline-first', () => Math.random() * 5), new AppCopy(db, 'ai-first', () => Math.random() * 5)];
    const results = await Promise.all(titles(300).map((t, i) => copies[i % 3].capture(t, i % 2 ? 'typed' : 'voice', { snackbar: false })));
    await Promise.all([...results.map((r) => r!.done), ...copies.flatMap((c) => [c.retryWaiting(), c.retryWaiting()])]);
    await settle(db, copies);
    const open = await openTasks(db);
    expect(open).toHaveLength(300);
    expect(new Set(open.map((t) => t.title)).size).toBe(300);
    expect(new Set(open.map((t) => t.id)).size).toBe(300);
    expect(new Set(open.map((t) => t.path.toLowerCase())).size).toBe(300);
  }, 60_000);
});

describe('stress: the lock itself', () => {
  it('runs one holder at a time per name, in order, and keeps going after a failure', async () => {
    const seen: string[] = [];
    let inside = 0;
    let most = 0;
    const job = (tag: string, fail = false) =>
      withLock('test-lock', async () => {
        inside++;
        most = Math.max(most, inside);
        await sleep(Math.random() * 3);
        seen.push(tag);
        inside--;
        if (fail) throw new Error(tag);
        return tag;
      });
    const all = await Promise.allSettled(Array.from({ length: 50 }, (_, i) => job(`j${i}`, i % 7 === 0)));
    expect(most).toBe(1);
    expect(seen).toEqual(Array.from({ length: 50 }, (_, i) => `j${i}`));
    expect(all.filter((r) => r.status === 'rejected')).toHaveLength(8);
  });

  it('different names run side by side', async () => {
    let inside = 0;
    let most = 0;
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        withLock(`name-${i}`, async () => {
          inside++;
          most = Math.max(most, inside);
          await sleep(10);
          inside--;
        }),
      ),
    );
    expect(most).toBeGreaterThan(1);
  });
});
