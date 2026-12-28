// Unit, integration, and stress tests for:
// 1. Flexible weekly tasks (due_week without a specific date, e.g. "Weekly shop")
// 2. Removable @contexts / @lists (fixing stuck @shopping) & customizable task categories
// 3. AI assistant permissions to create/remove contexts, create/remove categories, and schedule due_week
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, settings, type AppSettings } from '../src/app/settings';
import { TaskService, tasksFromFiles } from '../src/app/taskService';
import {
  CATEGORIES,
  addWeeks,
  assistantSystemPrompt,
  contextsInUse,
  currentWeek,
  derivePipeline,
  describeMutation,
  instanceId,
  isValidWeek,
  isoWeek,
  merge3,
  minimizeTasks,
  missedTasks,
  nextWeekOccurrence,
  overdueCount,
  parseAssistantReply,
  parseQuickAdd,
  parseTaskFile,
  planToday,
  plannedGroups,
  serializeTask,
  seriesId,
  thisWeekTasks,
  weekEnd,
  weekLabel,
  weekStart,
  weekValue,
  type Task,
} from '../src/core';
import type { Capture, CaptureStore, FileStore, KeyValue, LocalDb, LocalFile } from '../src/storage/repo';

vi.mock('../src/app/cards', () => ({ cardStore: { add: async () => undefined, remove: async () => undefined } }));
vi.mock('../src/storage/db', () => {
  const kv = new Map<string, unknown>();
  return {
    localDb: {
      kv: {
        get: async <T,>(k: string) => kv.get(k) as T,
        set: async (k: string, v: unknown) => void kv.set(k, v),
        del: async (k: string) => void kv.delete(k),
      },
    },
  };
});

function makeDb(jitter = 0): LocalDb {
  const files = new Map<string, LocalFile>();
  const captures = new Map<string, Capture>();
  const kv = new Map<string, unknown>();
  const wait = () => (jitter > 0 ? new Promise((r) => setTimeout(r, Math.random() * jitter)) : Promise.resolve());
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

function makeService(jitter = 0, overrides: Partial<AppSettings> = {}) {
  const db = makeDb(jitter);
  const cfg: AppSettings = { ...DEFAULT_SETTINGS, sorting: 'offline-only', calendarMode: 'off', quickDo: false, ...overrides };
  const svc = new TaskService(db, () => cfg, () => {}, true, () => false);
  return { db, svc, cfg };
}

const mkTask = (o: Partial<Task>): Task => ({
  id: 'mic4x2k1q3f9a1c',
  title: 'Task',
  status: 'todo',
  estimated_minutes: 30,
  urgency_score: 3,
  category: 'Admin',
  tags: [],
  due_date: null,
  due_week: null,
  assignee: 'self',
  path: '/Inbox/Task.md',
  project: 'Inbox',
  notes: '',
  subtasks: [],
  ...o,
});

describe('ISO weeks and flexible weekly tasks (due_week)', () => {
  it('computes ISO 8601 weeks accurately across 52-week and 53-week year boundaries', () => {
    // 2026 has 53 ISO weeks: Mon 2026-12-28 .. Sun 2027-01-03 is 2026-W53
    expect(isoWeek(new Date(2026, 11, 14))).toBe('2026-W51'); // Mon
    expect(isoWeek(new Date(2026, 11, 20))).toBe('2026-W51'); // Sun
    expect(isoWeek(new Date(2026, 11, 28))).toBe('2026-W53'); // Mon
    expect(isoWeek(new Date(2027, 0, 1))).toBe('2026-W53'); // Fri Jan 1, 2027
    expect(isoWeek(new Date(2027, 0, 3))).toBe('2026-W53'); // Sun Jan 3, 2027
    expect(isoWeek(new Date(2027, 0, 4))).toBe('2027-W01'); // Mon Jan 4, 2027

    // 2024 Dec 31 belongs to 2025-W01; 2025 has only 52 weeks
    expect(isoWeek(new Date(2024, 11, 31))).toBe('2025-W01');
    expect(isValidWeek('2026-W53')).toBe(true);
    expect(isValidWeek('2025-W53')).toBe(false);
    expect(isValidWeek('2026-W00')).toBe(false);
    expect(isValidWeek('not-a-week')).toBe(false);

    // Shifting across year boundaries
    expect(addWeeks('2026-W52', 1)).toBe('2026-W53');
    expect(addWeeks('2026-W53', 1)).toBe('2027-W01');
    expect(addWeeks('2027-W01', -1)).toBe('2026-W53');
    expect(addWeeks('2025-W52', 1)).toBe('2026-W01');

    // Start & end are Monday and Sunday
    const mon = weekStart('2026-W51')!;
    const sun = weekEnd('2026-W51')!;
    expect(mon.getDay()).toBe(1);
    expect(sun.getDay()).toBe(0);
    expect(sun.getDate() - mon.getDate()).toBe(6);
  });

  it('produces friendly human labels for current, past, and future weeks', () => {
    const now = new Date(2026, 11, 16); // Wed 2026-W51
    expect(weekLabel('2026-W51', now)).toEqual({ text: 'this week', overdue: false });
    expect(weekLabel('2026-W52', now)).toEqual({ text: 'next week', overdue: false });
    expect(weekLabel('2026-W50', now)).toEqual({ text: 'last week', overdue: true });
    expect(weekLabel('2026-W48', now)).toEqual({ text: '3 weeks ago', overdue: true });
    expect(weekLabel('2027-W01', now)?.overdue).toBe(false);
    expect(weekLabel('2027-W01', now)?.text).toContain('week of');
  });

  it('round-trips due_week and custom categories cleanly in frontmatter & 3-way merge', () => {
    const t = mkTask({ title: 'Weekly shop', category: 'Shopping', due_date: null, due_week: '2026-W51', recurrence: 'weekly', tags: ['@shopping'] });
    const md = serializeTask(t);
    expect(md).toContain('due_week: "2026-W51"');
    expect(md).toContain('category: "Shopping"');
    const parsed = parseTaskFile('/Inbox/Weekly shop.md', md, () => 'fallback');
    expect(parsed.due_week).toBe('2026-W51');
    expect(parsed.due_date).toBeNull();
    expect(parsed.category).toBe('Shopping');

    // Invalid due_week is ignored; specific due_date clears due_week
    const bad = parseTaskFile('/Inbox/Bad.md', '---\nid: x\ntitle: "Bad"\nstatus: "todo"\ncategory: "home"\ndue_date: null\ndue_week: "2025-W53"\n---\n', () => 'x');
    expect(bad.due_week).toBeNull();
    expect(bad.category).toBe('Home');

    const both = parseTaskFile('/Inbox/Both.md', '---\nid: x\ntitle: "Both"\nstatus: "todo"\ndue_date: "2026-12-16"\ndue_week: "2026-W51"\n---\n', () => 'x');
    expect(both.due_date).toBe('2026-12-16');
    expect(both.due_week).toBeNull();

    // 3-way merge keeps concurrent due_week change + subtask tick
    const base = serializeTask(mkTask({ title: 'Weekly shop', due_week: '2026-W51', subtasks: [{ text: 'Milk', done: false }] }));
    const ours = serializeTask(mkTask({ title: 'Weekly shop', due_week: '2026-W52', subtasks: [{ text: 'Milk', done: false }] }));
    const theirs = serializeTask(mkTask({ title: 'Weekly shop', due_week: '2026-W51', subtasks: [{ text: 'Milk', done: true }] }));
    const merged = parseTaskFile('/Inbox/Weekly shop.md', merge3(base, ours, theirs), () => 'x');
    expect(merged.due_week).toBe('2026-W52');
    expect(merged.subtasks[0].done).toBe(true);
  });

  it('parses flexible weekly phrases in quick add without breaking exact date rules', () => {
    const wed = new Date(2026, 11, 16, 10, 0); // Wed 2026-W51
    const a = parseQuickAdd('Weekly shop this week @shopping', wed);
    expect(a.title).toBe('Weekly shop');
    expect(a.due_date).toBeNull();
    expect(a.due_week).toBe('2026-W51');
    expect(a.tags).toContain('@shopping');

    const b = parseQuickAdd('Clean the bathroom during the week', wed);
    expect(b.title).toBe('Clean the bathroom');
    expect(b.due_date).toBeNull();
    expect(b.due_week).toBe('2026-W51');

    const c = parseQuickAdd('Return parcel sometime next week', wed);
    expect(c.title).toBe('Return parcel');
    expect(c.due_date).toBeNull();
    expect(c.due_week).toBe('2026-W52');

    const d = parseQuickAdd('Weekly shop this week every week', wed);
    expect(d.title).toBe('Weekly shop');
    expect(d.due_date).toBeNull();
    expect(d.due_week).toBe('2026-W51');
    expect(d.recurrence).toBe('weekly');

    // Exact date phrases stay untouched
    const exact1 = parseQuickAdd('Submit report end of this week', wed);
    expect(exact1.due_date).toBe('2026-12-18');
    expect(exact1.due_week).toBeNull();

    const exact2 = parseQuickAdd('Plan trip next week', wed);
    expect(exact2.due_date).toBe('2026-12-21');
    expect(exact2.due_week).toBeNull();
  });

  it('integrates due_week cleanly into planner, Planned groups, overdueCount, pipeline, and rollover', () => {
    const wed = new Date(2026, 11, 16, 10, 0); // Wed 2026-W51
    const tToday = mkTask({ id: 't1', path: '/Inbox/Today.md', title: 'Due today', due_date: '2026-12-16' });
    const tWeek = mkTask({ id: 't2', path: '/Inbox/Shop.md', title: 'Weekly shop', due_week: '2026-W51' });
    const tPastWeek = mkTask({ id: 't3', path: '/Inbox/Old.md', title: 'Last week errand', due_week: '2026-W50' });
    const tNextWeek = mkTask({ id: 't4', path: '/Inbox/Next.md', title: 'Next week job', due_week: '2026-W52' });
    const tInbox = mkTask({ id: 't5', path: '/Inbox/Unsorted.md', title: 'Unsorted idea' });
    const all = [tToday, tWeek, tPastWeek, tNextWeek, tInbox];

    // planToday does not duplicate due_week tasks in Today suggestions
    const plan = planToday({ tasks: all, locked: new Set(), limit: 5, now: wed });
    expect(plan.due.map((t) => t.id)).toEqual(['t1']);
    expect(plan.suggested.map((t) => t.id)).toEqual(['t5']);

    // thisWeekTasks includes current week + carryover from past week, excludes future weeks
    expect(thisWeekTasks(all, wed).map((t) => t.id)).toEqual(['t3', 't2']);

    // plannedGroups places past week in Overdue, current week in This week, future week in Later
    const groups = Object.fromEntries(plannedGroups(all, wed).map((g) => [g.group, g.tasks.map((t) => t.id)]));
    expect(groups.Overdue).toEqual(['t3']);
    expect(groups.Today).toEqual(['t1']);
    expect(groups['This week']).toEqual(['t2']);
    expect(groups.Later).toEqual(['t4']);

    // overdueCount counts past week but not current week
    expect(overdueCount(all, wed)).toBe(1);

    // Daily rollover ignores flexible weekly tasks
    expect(missedTasks(all, wed)).toEqual([]);

    // Pipeline treats flexible weekly tasks as planned ('later'), not unsorted 'inbox'
    expect(derivePipeline(tWeek, new Set(['t2']), wed)).toBe('later');
    expect(derivePipeline(tInbox, new Set(['t5']), wed)).toBe('inbox');
  });

  it('spawns next-week flexible copies when ticking off a repeating weekly task', async () => {
    const { svc } = makeService();
    const curW = currentWeek();
    const nextW = addWeeks(curW, 1)!;
    const cap = await svc.capture('Weekly shop this week every week @shopping', 'typed', { snackbar: false });
    const created = (await cap!.done)!;
    expect(created.due_date).toBeNull();
    expect(created.due_week).toBe(curW);
    expect(created.recurrence).toBe('weekly');
    expect(created.tags).toContain('@shopping');

    await svc.setStatus(created.path, 'done', false);
    const open = (await svc.allTasks()).filter((t) => t.status !== 'done');
    expect(open).toHaveLength(1);
    expect(open[0].title).toBe('Weekly shop');
    expect(open[0].due_date).toBeNull();
    expect(open[0].due_week).toBe(nextW);
    expect(open[0].recurrence).toBe('weekly');
    expect(open[0].id).toBe(instanceId(created.id, nextW));
    expect(seriesId(open[0].id)).toBe(seriesId(created.id));

    // Moving to Today clears due_week; moving back to Next week clears due_date & due_time
    const movedToday = (await svc.update(open[0].path, { due_date: '2026-12-16', due_time: '14:00' }, { skipTodayCheck: true }))!;
    expect(movedToday.due_date).toBe('2026-12-16');
    expect(movedToday.due_week).toBeNull();

    const movedWeek = (await svc.update(movedToday.path, { due_week: nextW }, { skipTodayCheck: true }))!;
    expect(movedWeek.due_date).toBeNull();
    expect(movedWeek.due_time).toBeNull();
    expect(movedWeek.due_week).toBe(nextW);
  });
});

describe('removing stuck @contexts (like @shopping) and custom categories', () => {
  it('strips @shopping from all open tasks so it disappears completely, and supports full Undo', async () => {
    const { svc } = makeService();
    const t1 = (await (await svc.capture('Buy milk @shopping', 'typed', { snackbar: false }))!.done)!;
    const t2 = (await (await svc.capture('Buy bread @shopping #groceries', 'typed', { snackbar: false }))!.done)!;
    const tDone = (await (await svc.capture('Old shop @shopping', 'typed', { snackbar: false }))!.done)!;
    await svc.setStatus(tDone.path, 'done', false);

    expect(contextsInUse(await svc.allTasks()).map((u) => u.name)).toContain('shopping');

    const { restore, count } = await svc.stripContextTag('shopping');
    expect(count).toBe(2);
    expect(contextsInUse(await svc.allTasks()).some((u) => u.name === 'shopping')).toBe(false);
    expect((await svc.get(t1.path))!.tags).not.toContain('@shopping');
    expect((await svc.get(t2.path))!.tags).toEqual(['groceries']);
    // Completed task history untouched
    expect((await svc.get(tDone.path))!.tags).toContain('@shopping');

    // Undo restores all stripped tasks cleanly
    for (const r of restore) await svc.writeRaw(r.path, r.content);
    expect(contextsInUse(await svc.allTasks()).find((u) => u.name === 'shopping')?.count).toBe(2);
  });

  it('reassigns open tasks when a custom category is removed, and restores on Undo', async () => {
    const { svc } = makeService();
    const t = (await svc.createStructured({ title: 'Buy coffee beans', category: 'Shopping' }, 'assistant'))!;
    expect(t.category).toBe('Shopping');

    const { restore, count } = await svc.reassignCategory('Shopping', 'Admin');
    expect(count).toBe(1);
    expect((await svc.get(t.path))!.category).toBe('Admin');

    for (const r of restore) await svc.writeRaw(r.path, r.content);
    expect((await svc.get(t.path))!.category).toBe('Shopping');
  });
});

describe('AI assistant: categories, @contexts, and flexible weekly tasks', () => {
  const prevSettings = { ...DEFAULT_SETTINGS };

  beforeEach(async () => {
    await settings.update({
      contexts: [...DEFAULT_SETTINGS.contexts],
      categories: [...CATEGORIES],
      activeContext: null,
      contextUntil: null,
      wifiContexts: {},
    });
  });

  afterEach(async () => {
    await settings.update(prevSettings);
  });

  it('tells the model it CAN create/remove categories and @lists, and exposes custom categories', () => {
    const prompt = assistantSystemPrompt([], ['Inbox'], new Date(2026, 11, 16), {
      settings: DEFAULT_SETTINGS,
      platform: 'android',
      contexts: ['Home', 'Work', 'Out', 'shopping'],
      categories: [...CATEGORIES, 'Shopping'],
    });
    expect(prompt).toContain('CREATE_CONTEXT');
    expect(prompt).toContain('REMOVE_CONTEXT');
    expect(prompt).toContain('CREATE_CATEGORY');
    expect(prompt).toContain('REMOVE_CATEGORY');
    expect(prompt).toContain('"Shopping"');
    expect(prompt).toContain('"due_week"');
    expect(prompt).toContain('2026-W51');
  });

  it('parses CREATE_CATEGORY + task using that new category in the same turn, plus CREATE/REMOVE_CONTEXT and due_week', () => {
    const wed = new Date(2026, 11, 16); // 2026-W51
    const reply = parseAssistantReply(
      JSON.stringify({
        chat_reply: 'Created Shopping and added Weekly shop for this week.',
        mutations: [
          { action: 'CREATE_CATEGORY', name: 'Shopping' },
          { action: 'CREATE_CONTEXT', name: '@Shopping', kind: 'list' },
          { action: 'CREATE_TASK', payload: { title: 'Weekly shop', category: 'Shopping', due_week: 'this_week', repeat: 'weekly', tags: ['@shopping'] } },
          { action: 'REMOVE_CONTEXT', payload: { name: 'OldList' } },
          { action: 'REMOVE_CATEGORY', name: 'Learning' },
        ],
      }),
      new Set(),
      CATEGORIES,
      wed,
    )!;
    expect(reply.dropped).toBe(0);
    expect(reply.mutations).toHaveLength(5);
    expect(reply.mutations[0]).toEqual({ action: 'CREATE_CATEGORY', name: 'Shopping' });
    expect(reply.mutations[1]).toEqual({ action: 'CREATE_CONTEXT', name: 'Shopping', kind: 'list' });
    expect(reply.mutations[2]).toMatchObject({
      action: 'CREATE_TASK',
      payload: { title: 'Weekly shop', category: 'Shopping', due_week: '2026-W51', due_date: null, repeat: 'weekly', tags: ['@shopping'] },
    });
    expect(reply.mutations[3]).toEqual({ action: 'REMOVE_CONTEXT', name: 'OldList', remove_from_tasks: true });
    expect(reply.mutations[4]).toEqual({ action: 'REMOVE_CATEGORY', name: 'Learning' });
    expect(describeMutation(reply.mutations[0], (x) => x)).toContain('New category “Shopping”');
    expect(describeMutation(reply.mutations[1], (x) => x)).toContain('New @shopping list');
    expect(describeMutation(reply.mutations[2], (x) => x)).toContain('repeats weekly');
    expect(describeMutation(reply.mutations[3], (x) => x)).toContain('Remove @oldlist');
    expect(describeMutation(reply.mutations[4], (x) => x)).toContain('Remove category “Learning”');
  });

  it('validates weekValue and exposes due_week in minimizeTasks', () => {
    const wed = new Date(2026, 11, 16);
    expect(weekValue('this_week', wed)).toBe('2026-W51');
    expect(weekValue('next_week', wed)).toBe('2026-W52');
    expect(weekValue('2026-w53', wed)).toBe('2026-W53');
    expect(weekValue('2025-W53', wed)).toBeUndefined();
    expect(weekValue(null, wed)).toBeNull();

    const mini = minimizeTasks([mkTask({ id: 'w1', title: 'Weekly shop', due_week: '2026-W51', category: 'Shopping' })], wed);
    expect(mini[0]).toMatchObject({ id: 'w1', week: '2026-W51', category: 'Shopping' });
  });
});

describe('stress tests: categories, contexts, and flexible weekly recurrence', () => {
  it('stress: 60 consecutive weeks of completing a repeating flexible Weekly shop across 2025 → 2026 (W53) → 2027', () => {
    let week = '2025-W48';
    const seen = new Set<string>([week]);
    for (let i = 0; i < 60; i++) {
      const start = weekStart(week)!;
      // Complete on a random weekday within that week (Mon..Sun)
      const completedOn = new Date(start.getFullYear(), start.getMonth(), start.getDate() + (i % 7));
      const next = nextWeekOccurrence('weekly', week, completedOn)!;
      expect(isValidWeek(next)).toBe(true);
      expect(next > week).toBe(true);
      expect(seen.has(next)).toBe(false);
      seen.add(next);
      // Confirm deterministic instance ID round-trips through seriesId
      const id = instanceId('mic4x2k1q3f9a1c', next);
      expect(seriesId(id)).toBe('mic4x2k1q3f9a1c');
      week = next;
    }
    expect(seen.has('2026-W53')).toBe(true);
    expect(seen.has('2027-W01')).toBe(true);
    expect(seen.has('2025-W53')).toBe(false);
  });

  it('stress: 120 tasks across 15 @contexts with repeated remove + undo cycles leaves zero stuck @tags', async () => {
    const { db, svc } = makeService(1);
    const ctxNames = ['shopping', 'errands', 'garden', 'calls', 'finance', 'health', 'garage', 'kitchen', 'car', 'town', 'gym', 'school', 'studio', 'reading', 'gifts'];
    const captures: Promise<Task | null>[] = [];
    for (let i = 0; i < 120; i++) {
      const c1 = ctxNames[i % ctxNames.length];
      const c2 = ctxNames[(i + 5) % ctxNames.length];
      const weekly = i % 3 === 0 ? ' this week' : '';
      const r = await svc.capture(`Task item ${i + 1}${weekly} @${c1} @${c2}`, 'typed', { snackbar: false });
      captures.push(r!.done);
    }
    await Promise.all(captures);
    const allInitial = tasksFromFiles(await db.files.all());
    expect(allInitial).toHaveLength(120);
    expect(allInitial.filter((t) => !!t.due_week)).toHaveLength(40);

    // Remove half the contexts, verify none remain in contextsInUse, then Undo one and verify it comes back
    const toRemove = ctxNames.slice(0, 8);
    let shoppingRestore: { path: string; content: string }[] = [];
    for (const name of toRemove) {
      const res = await svc.stripContextTag(name);
      expect(res.count).toBeGreaterThan(0);
      if (name === 'shopping') shoppingRestore = res.restore;
      const inUse = contextsInUse(tasksFromFiles(await db.files.all()));
      expect(inUse.some((u) => u.name === name)).toBe(false);
    }

    // Undo removing @shopping
    for (const r of shoppingRestore) await svc.writeRaw(r.path, r.content);
    const afterUndo = contextsInUse(tasksFromFiles(await db.files.all()));
    expect(afterUndo.find((u) => u.name === 'shopping')?.count).toBe(16);

    // Remove @shopping again cleanly
    await svc.stripContextTag('shopping');
    expect(contextsInUse(tasksFromFiles(await db.files.all())).some((u) => u.name === 'shopping')).toBe(false);
  }, 30_000);

  it('stress: 50 custom category creations, task assignments, removals, and reassignments preserve every task', async () => {
    const { svc } = makeService(0);
    const createdPaths: string[] = [];
    for (let i = 0; i < 50; i++) {
      const cat = `CustomCat${i % 10}`;
      const t = (await svc.createStructured({ title: `Item ${i + 1}`, category: cat, due_week: i % 2 === 0 ? '2026-W51' : undefined }, 'assistant'))!;
      expect(t.category).toBe(cat);
      createdPaths.push(t.path);
    }
    expect(createdPaths).toHaveLength(50);

    // Remove all 10 custom categories and verify every single task reassigns cleanly without loss
    const restores: { path: string; content: string }[] = [];
    for (let i = 0; i < 10; i++) {
      const res = await svc.reassignCategory(`CustomCat${i}`, 'Admin');
      expect(res.count).toBe(5);
      restores.push(...res.restore);
    }
    const allAfter = await svc.allTasks();
    expect(allAfter).toHaveLength(50);
    expect(allAfter.every((t) => t.category === 'Admin')).toBe(true);

    // Undo all reassignments
    for (const r of restores) await svc.writeRaw(r.path, r.content);
    const allRestored = await svc.allTasks();
    expect(allRestored.filter((t) => t.category === 'CustomCat0')).toHaveLength(5);
    expect(allRestored.filter((t) => t.category === 'CustomCat9')).toHaveLength(5);
  });
});
