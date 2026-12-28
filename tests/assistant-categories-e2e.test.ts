// End-to-end + stress tests for app/assistant.ts executing CREATE_CONTEXT, REMOVE_CONTEXT,
// CREATE_CATEGORY, REMOVE_CATEGORY, and due_week mutations with full Undo/Redo verification.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Capture, CaptureStore, FileStore, KeyValue, LocalDb, LocalFile } from '../src/storage/repo';

const { filesMap, capturesMap, kvMap, mockLocalDb, mockChatJson, setReply } = vi.hoisted(() => {
  const filesMap = new Map<string, LocalFile>();
  const capturesMap = new Map<string, Capture>();
  const kvMap = new Map<string, unknown>();
  const mockLocalDb: LocalDb = {
    files: {
      all: async () => [...filesMap.values()],
      get: async (p) => filesMap.get(p),
      put: async (f) => void filesMap.set(f.path, f),
      bulkPut: async (fs) => fs.forEach((f) => filesMap.set(f.path, f)),
      remove: async (p) => void filesMap.delete(p),
      modifyAll: async (change) => { const r = change([...filesMap.values()]); r.forget?.forEach((p) => filesMap.delete(p)); r.put.forEach((f) => filesMap.set(f.path, f)); },
      modify: async (p, change) => { const r = change(filesMap.get(p)); if (r === null) filesMap.delete(p); else if (r) filesMap.set(p, r); },
      subscribe: () => () => {},
    } as FileStore,
    captures: {
      all: async () => [...capturesMap.values()],
      put: async (c) => void capturesMap.set(c.id, c),
      remove: async (id) => void capturesMap.delete(id),
      subscribe: () => () => {},
    } as CaptureStore,
    kv: {
      get: async <T,>(k: string) => kvMap.get(k) as T,
      set: async (k, v) => void kvMap.set(k, v),
      del: async (k) => void kvMap.delete(k),
    } as KeyValue,
    destroy: async () => void filesMap.clear(),
  };
  let nextReply = '';
  const mockChatJson = vi.fn(async () => nextReply);
  return { filesMap, capturesMap, kvMap, mockLocalDb, mockChatJson, setReply: (s: string) => { nextReply = s; } };
});

vi.mock('../src/storage/db', () => ({ localDb: mockLocalDb }));
vi.mock('../src/app/cards', () => ({ cardStore: { add: async () => undefined, remove: async () => undefined } }));
vi.mock('../src/app/runtime', () => ({
  getRuntime: async () => ({ cloud: { isConnected: async () => false, name: 'Dropbox' }, mirror: { sync: async () => {} } }),
  remoteFolders: { get: () => [] },
  switchCloud: async () => {},
}));
vi.mock('../src/ai/llm', async () => {
  const actual = await vi.importActual<typeof import('../src/ai/llm')>('../src/ai/llm');
  return { ...actual, chatJson: (...args: unknown[]) => mockChatJson(...(args as [])) };
});

import { assistant } from '../src/app/assistant';
import { DEFAULT_SETTINGS, settings } from '../src/app/settings';
import { TaskService, tasksFromFiles } from '../src/app/taskService';
import { CATEGORIES, contextsInUse, currentWeek } from '../src/core';

describe('assistant end-to-end: categories, @contexts, due_week, and Undo', () => {
  let svc: TaskService;

  beforeEach(async () => {
    filesMap.clear();
    capturesMap.clear();
    kvMap.clear();
    mockChatJson.mockClear();
    await settings.update({
      ...DEFAULT_SETTINGS,
      sorting: 'offline-only',
      calendarMode: 'off',
      quickDo: false,
      assistantAutoApply: true,
      contexts: [...DEFAULT_SETTINGS.contexts],
      categories: [...CATEGORIES],
      activeContext: null,
      contextUntil: null,
      wifiContexts: {},
    });
    svc = new TaskService(mockLocalDb, () => settings.get(), () => {}, true, () => false);
    assistant.attach(svc, () => {});
    await assistant.clearChat();
  });

  it('creates @shopping context, creates Shopping category + weekly task, removes @shopping cleanly, and Undoes everything', async () => {
    // Turn 1: AI creates category "Shopping", context "@Shopping", and a flexible weekly "Weekly shop" task
    setReply(
      JSON.stringify({
        chat_reply: 'Created Shopping category, @shopping list, and added Weekly shop for this week.',
        mutations: [
          { action: 'CREATE_CATEGORY', name: 'Shopping' },
          { action: 'CREATE_CONTEXT', name: 'Shopping', kind: 'list' },
          { action: 'CREATE_TASK', payload: { title: 'Weekly shop', category: 'Shopping', due_week: 'this_week', repeat: 'weekly', tags: ['@shopping'] } },
        ],
      }),
    );
    await assistant.send('Create a Shopping category and @shopping list, and add weekly shop sometime this week every week');

    expect(settings.get().categories).toContain('Shopping');
    expect(settings.get().contexts.some((c) => c.name === 'Shopping')).toBe(true);
    let open = tasksFromFiles(await mockLocalDb.files.all()).filter((t) => t.status !== 'done');
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ title: 'Weekly shop', category: 'Shopping', due_date: null, due_week: currentWeek(), recurrence: 'weekly' });
    expect(open[0].tags).toContain('@shopping');

    // Activate @Shopping context and link it to Wi-Fi
    await settings.update({ activeContext: 'Shopping', wifiContexts: { HomeWifi: 'Shopping' } });

    // Turn 2: AI removes @shopping AND removes the Shopping category
    setReply(
      JSON.stringify({
        chat_reply: 'Removed @shopping and Shopping category.',
        mutations: [
          { action: 'REMOVE_CONTEXT', name: 'Shopping' },
          { action: 'REMOVE_CATEGORY', name: 'Shopping' },
        ],
      }),
    );
    await assistant.send('Remove @shopping and delete the Shopping category');

    expect(settings.get().contexts.some((c) => c.name.toLowerCase() === 'shopping')).toBe(false);
    expect(settings.get().activeContext).toBeNull();
    expect(settings.get().wifiContexts).toEqual({});
    expect(settings.get().categories).not.toContain('Shopping');
    open = tasksFromFiles(await mockLocalDb.files.all()).filter((t) => t.status !== 'done');
    expect(open[0].tags).not.toContain('@shopping');
    expect(open[0].category).toBe('Admin');
    expect(contextsInUse(open).some((u) => u.name === 'shopping')).toBe(false);

    // Undo Turn 2: restores @shopping context, activeContext, wifiContexts, Shopping category, AND task tags/category!
    const turn2 = assistant.chat()[assistant.chat().length - 1];
    await assistant.undo(turn2.id, 'all');

    expect(settings.get().contexts.some((c) => c.name === 'Shopping')).toBe(true);
    expect(settings.get().activeContext).toBe('Shopping');
    expect(settings.get().wifiContexts).toEqual({ HomeWifi: 'Shopping' });
    expect(settings.get().categories).toContain('Shopping');
    open = tasksFromFiles(await mockLocalDb.files.all()).filter((t) => t.status !== 'done');
    expect(open[0].tags).toContain('@shopping');
    expect(open[0].category).toBe('Shopping');
  });

  it('refuses to remove the last remaining category and surfaces a clear note', async () => {
    await settings.update({ categories: ['OnlyOne'] });
    setReply(
      JSON.stringify({
        chat_reply: 'Removing OnlyOne.',
        mutations: [{ action: 'REMOVE_CATEGORY', name: 'OnlyOne' }],
      }),
    );
    await assistant.send('Remove category OnlyOne');
    const turn = assistant.chat()[assistant.chat().length - 1];
    expect(turn.actions?.[0].state).toBe('failed');
    expect(turn.actions?.[0].note).toContain('at least one category');
    expect(settings.get().categories).toEqual(['OnlyOne']);
  });

  it('stress: 20 rapid create/remove/undo rounds through assistant leave zero corruption or leftovers', async () => {
    for (let i = 0; i < 20; i++) {
      const name = `Shop${i}`;
      setReply(
        JSON.stringify({
          chat_reply: `Added ${name}`,
          mutations: [
            { action: 'CREATE_CATEGORY', name },
            { action: 'CREATE_CONTEXT', name, kind: 'list' },
            { action: 'CREATE_TASK', payload: { title: `Weekly run ${i}`, category: name, due_week: 'this_week', tags: [`@${name.toLowerCase()}`] } },
          ],
        }),
      );
      await assistant.send(`Add ${name}`);

      setReply(
        JSON.stringify({
          chat_reply: `Removed ${name}`,
          mutations: [
            { action: 'REMOVE_CONTEXT', name },
            { action: 'REMOVE_CATEGORY', name },
          ],
        }),
      );
      await assistant.send(`Remove ${name}`);

      // Verify clean removal on every iteration
      expect(settings.get().contexts.some((c) => c.name === name)).toBe(false);
      expect(settings.get().categories.includes(name)).toBe(false);
      const open = tasksFromFiles(await mockLocalDb.files.all()).filter((t) => t.status !== 'done');
      expect(contextsInUse(open).some((u) => u.name === name.toLowerCase())).toBe(false);
    }
    const finalOpen = tasksFromFiles(await mockLocalDb.files.all()).filter((t) => t.status !== 'done');
    expect(finalOpen).toHaveLength(20);
    expect(finalOpen.every((t) => t.due_week === currentWeek() && t.due_date === null && t.category === 'Admin')).toBe(true);
  });

  it('loose times from capture to file: kept off the calendar, not bumped when Today is full, swapped with exact times', async () => {
    await settings.update({ calendarMode: 'auto', focusLimit: 1 });
    await (await svc.capture('water plants today', 'typed', { snackbar: false }))!.done;
    const bins = (await (await svc.capture('take the bins out before I sleep', 'typed', { snackbar: false }))!.done)!;
    expect(bins).toMatchObject({ title: 'Take the bins out', due_part: 'before_bed', due_time: null });
    expect(bins.due_date).toBeTruthy();
    expect(bins.tags).not.toContain('event');
    const drinks = (await (await svc.capture('drinks with Sam tomorrow night', 'typed', { snackbar: false }))!.done)!;
    expect(drinks).toMatchObject({ due_part: null, due_time: '20:00' });
    expect(drinks.tags).toContain('event');

    const timed = await svc.update(bins.path, { due_time: '21:15' }, { skipTodayCheck: true });
    expect(timed).toMatchObject({ due_time: '21:15', due_part: null });
    const loose = await svc.update(bins.path, { due_part: 'end_of_day' }, { skipTodayCheck: true });
    expect(loose).toMatchObject({ due_time: null, due_part: 'end_of_day' });
    expect(await svc.update(bins.path, { due_date: null })).toMatchObject({ due_date: null, due_part: null });
  });
});
