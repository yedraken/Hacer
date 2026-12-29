// The assistant and the newer features: habits, goals, templates, timers, planning, projects and layout.
// A scripted "model" replies; everything after that is the app's own code.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileStore, LocalDb, LocalFile } from '../src/storage/repo';

const h = vi.hoisted(() => {
  const files = new Map<string, LocalFile>();
  const kv = new Map<string, unknown>();
  const db = {
    files: {
      all: async () => [...files.values()], get: async (p: string) => files.get(p), put: async (f: LocalFile) => void files.set(f.path, f),
      modify: async (p: string, change: Parameters<FileStore['modify']>[1]) => {
        const next = change(files.get(p));
        if (next === null) files.delete(p);
        else if (next) files.set(p, next);
      },
      bulkPut: async (fs: LocalFile[]) => fs.forEach((f) => files.set(f.path, f)), remove: async (p: string) => void files.delete(p), subscribe: () => () => {},
    } as unknown as FileStore,
    captures: { all: async () => [], put: async () => {}, remove: async () => {}, subscribe: () => () => {} },
    kv: { get: async (k: string) => kv.get(k), set: async (k: string, v: unknown) => void kv.set(k, v), del: async (k: string) => void kv.delete(k) },
    destroy: async () => {},
  } as unknown as LocalDb;
  return { files, kv, db, reply: '', system: '', sent: [] as { content: string }[], events: [] as unknown[] };
});
vi.mock('../src/storage/db', () => ({ localDb: h.db }));
vi.mock('../src/app/cards', () => ({ cardStore: { add: async () => undefined, remove: async () => undefined, all: async () => [] } }));
vi.mock('../src/app/runtime', () => ({ getRuntime: async () => ({ cloud: { isConnected: async () => false, name: 'Dropbox' }, mirror: { sync: async () => {} } }), remoteFolders: { get: () => [] }, switchCloud: async () => {} }));
vi.mock('../src/app/calendarSync', () => ({ readBusy: async () => h.events, externalBusy: (b: unknown) => b }));
vi.mock('../src/ai/llm', async () => ({ ...(await vi.importActual<object>('../src/ai/llm')), chatJson: async (system: string, messages: { content: string }[]) => ((h.system = system), (h.sent = messages), h.reply) }));

import { assistant } from '../src/app/assistant';
import { ACTIONS } from '../src/app/assistantActions';
import { DEFAULT_SETTINGS, settings } from '../src/app/settings';
import { TaskService, habitsFromFiles, tasksFromFiles } from '../src/app/taskService';
import { timers } from '../src/app/timers';
import { ACCESS, assistantSystemPrompt, CAPABILITIES, checkSettings, DEFAULT_LAYOUT, FEATURES, goalsFromFiles, goalTotal, honestReply, isPaused, minimizeTasks, needsTap, newHabit, NOT_FOR_ASSISTANT, parseAssistantReply, readSetting, SETTING_SPECS, SETTINGS_SECTIONS, SMALL, taskTemplates, timersOf, todayStr, voiceSystemPrompt, workflowOf, type ActionName, type Mutation } from '../src/core';

const NOW = new Date('2026-12-28T19:00'); // a Monday
let svc: TaskService;
const tasks = () => tasksFromFiles([...h.files.values()]);
const task = (title: string) => tasks().find((t) => t.title === title)!;
const habits = () => habitsFromFiles([...h.files.values()]);
const habit = (name: string) => habits().habits.find((x) => x.name === name)!;
const goals = () => goalsFromFiles([...h.files.values()]);
const templates = () => taskTemplates([...h.files.values()]);
const live = () => timersOf(tasks(), timers.get());
const ask = async (mutations: unknown[], chat_reply = 'Done!') => {
  h.reply = JSON.stringify({ chat_reply, mutations });
  await assistant.send('go');
  return assistant.chat().at(-1)!;
};
const add = (title: string, o: Record<string, unknown> = {}) => svc.createStructured({ title, due_date: todayStr(), ...o }, 'test');

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  vi.stubGlobal('window', { dispatchEvent: () => true, addEventListener: () => {} });
  h.files.clear(); h.kv.clear(); h.events = [];
  await settings.update({ ...DEFAULT_SETTINGS, sorting: 'offline-only', calendarMode: 'off', quickDo: false, layout: DEFAULT_LAYOUT });
  for (const r of timers.get().runs) await timers.putBack(r.key, null, false);
  svc = new TaskService(h.db, () => settings.get(), () => {}, true, () => false);
  assistant.attach(svc, () => {});
  await assistant.clearChat();
  await svc.saveHabit(newHabit({ name: 'Read', small: 'one page' }));
  await svc.saveHabit(newHabit({ name: 'Drink water', kind: 'count', target: 8, unit: 'glasses' }));
  await svc.createGoal('Read 20 books', { why: 'fun', target: 20, unit: 'books', habit: null, started: null, milestones: [{ text: 'Reach five books', done: false }], log: [], extra: [] }, '2027-12-31');
  await svc.saveTaskTemplate('Packing', ['Passport', 'Socks']);
  await svc.createProject('Garden');
  await add('Study', { estimated_minutes: 30, duration: 45 });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('every action in the registry works, and Undo puts back exactly what it changed', () => {
  type Check = () => void;
  /** What to ask for, and what has to be true after. A new action without an entry here fails the first test. */
  const cases: Record<keyof typeof ACTIONS, { setup?: () => Promise<unknown>; m: () => Record<string, unknown>; ok: Check }> = {
    CREATE_PROJECT: { m: () => ({ name: 'Kitchen' }), ok: () => expect([...h.files.keys()]).toContain('/Projects/Kitchen/_project.yaml') },
    UPDATE_PROJECT: { m: () => ({ project: 'garden', flow: 'sequential', by: '2027-03-01' }), ok: () => expect(h.files.get('/Projects/Garden/_project.yaml')!.content).toMatch(/flow: sequential[\s\S]*goal_date: "2027-03-01"/) },
    CREATE_HABIT: { m: () => ({ payload: { name: 'Gym', per_week: 3, remind: 'evening', small: 'ten squats' } }), ok: () => expect(habit('Gym')).toMatchObject({ kind: 'bool', perWeek: 3, remind: 'evening', small: 'ten squats', started: '2026-12-28' }) },
    UPDATE_HABIT: { m: () => ({ habit: 'read', payload: { days: ['mon', 'wed'], cue: 'When I get into bed' } }), ok: () => expect(habit('Read')).toMatchObject({ days: [1, 3], perWeek: 0, cue: 'When I get into bed', small: 'one page' }) },
    LOG_HABIT: { m: () => ({ habit: 'Drink water', value: 5 }), ok: () => expect(habits().logs.get('2026-12-28')!.habits).toEqual({ drink_water: 5 }) },
    PAUSE_HABIT: { m: () => ({ habit: 'Read', until: '2027-01-04' }), ok: () => { expect(isPaused(habit('Read'))).toBe(true); expect(isPaused(habit('Read'), new Date('2027-01-03T12:00'))).toBe(true); expect(isPaused(habit('Read'), new Date('2027-01-04T12:00'))).toBe(false); } },
    RESUME_HABIT: { setup: () => svc.saveHabit({ ...habit('Read'), breaks: '2026-12-20/' }), m: () => ({ habit: 'Read' }), ok: () => expect(habit('Read').breaks).toBe('2026-12-20/2026-12-27') },
    DELETE_HABIT: { m: () => ({ habit: 'Read' }), ok: () => expect(habits().habits.map((x) => x.name)).toEqual(['Drink water']) },
    GET_HABIT_PROGRESS: { m: () => ({}), ok: () => expect(assistant.chat().at(-1)!.actions![0].answer).toContain('Drink water: today not yet') },
    CREATE_GOAL: { m: () => ({ name: 'Save for a car', payload: { target: '£5,000', by: '2027-12-01', milestones: ['Reach £1,000'], habit: 'Read' } }), ok: () => expect(goals()['Save for a car']).toMatchObject({ target: 5000, unit: '£', habit: 'read', milestones: [{ text: 'Reach £1,000', done: false }] }) },
    UPDATE_GOAL: { m: () => ({ goal: 'Read 20 books', payload: { habit: 'read', target: 24, by: null } }), ok: () => { expect(goals()['Read 20 books']).toMatchObject({ habit: 'read', target: 24, why: 'fun' }); expect(h.files.get('/Projects/Read 20 books/_project.yaml')!.content).not.toContain('goal_date'); } },
    LOG_GOAL: { m: () => ({ goal: 'read 20 books', amount: 3, note: 'holiday reading' }), ok: () => { expect(goalTotal(goals()['Read 20 books'])).toBe(3); expect(assistant.chat().at(-1)!.actions![0].answer).toContain('3 of 20 books (15%)'); } },
    ADD_MILESTONES: { m: () => ({ goal: 'Read 20 books', milestones: ['Reach ten books'] }), ok: () => expect(goals()['Read 20 books'].milestones.map((x) => x.text)).toEqual(['Reach five books', 'Reach ten books']) },
    SET_MILESTONE: { m: () => ({ goal: 'Read 20 books', milestone: 'five books' }), ok: () => expect(goals()['Read 20 books'].milestones[0].done).toBe(true) },
    DELETE_GOAL: { m: () => ({ goal: 'Read 20 books' }), ok: () => expect(goals()).toEqual({}) },
    GET_GOAL_PROGRESS: { m: () => ({}), ok: () => expect(assistant.chat().at(-1)!.actions![0].answer).toContain('next: Reach five books') },
    CREATE_TEMPLATE: { m: () => ({ name: 'Weekly shop', items: ['Milk', 'Bread'] }), ok: () => expect(templates().map((t) => t.name)).toEqual(['Packing', 'Weekly shop']) },
    UPDATE_TEMPLATE: { m: () => ({ template: 'packing', name: 'Packing list', add: ['Charger'], remove: ['socks'] }), ok: () => expect(templates().map((t) => [t.name, t.items])).toEqual([['Packing list', ['Passport', 'Charger']]]) },
    DELETE_TEMPLATE: { m: () => ({ template: 'Packing' }), ok: () => expect(templates()).toEqual([]) },
    USE_TEMPLATE: { m: () => ({ template: 'Packing', title: 'Pack for Rome', due_date: '2026-12-29' }), ok: () => { expect(task('Pack for Rome')).toMatchObject({ due_date: '2026-12-29' }); expect(task('Pack for Rome').subtasks.map((s) => s.text)).toEqual(['Passport', 'Socks']); } },
    SAVE_AS_TEMPLATE: { setup: () => svc.appendSteps(task('Study').path, ['Notes', 'Quiz']), m: () => ({ target_id: task('Study').id, name: 'Study session' }), ok: () => expect(templates().find((t) => t.name === 'Study session')!.items).toEqual(['Notes', 'Quiz']) },
    START_TIMER: { m: () => ({ target_id: task('Study').id }), ok: () => expect(live()).toMatchObject([{ title: 'Study', phase: 'running', total: 45 * 60_000 }]) },
    PAUSE_TIMER: { setup: () => timers.start(task('Study'), 45), m: () => ({}), ok: () => expect(live()[0].phase).toBe('paused') },
    RESUME_TIMER: { setup: async () => { await timers.start(task('Study'), 45); await timers.pause(live()[0]); }, m: () => ({ target_id: task('Study').id }), ok: () => expect(live()[0].phase).toBe('running') },
    ADD_TIMER_TIME: { setup: () => timers.start(task('Study'), 45), m: () => ({ minutes: 10 }), ok: () => { expect(live()[0].total).toBe(55 * 60_000); expect(assistant.chat().at(-1)!.actions![0].answer).toBe('Study: 55:00 left'); } },
    STOP_TIMER: { setup: () => timers.start(task('Study'), 45), m: () => ({}), ok: () => expect(live()).toEqual([]) },
    GET_TIMERS: { setup: () => timers.start(task('Study'), 45), m: () => ({}), ok: () => expect(assistant.chat().at(-1)!.actions![0].answer).toBe('Study: 45:00 left') },
    GET_DAY_PLAN: { m: () => ({}), ok: () => expect(assistant.chat().at(-1)!.actions![0].answer).toMatch(/45 min of tasks[\s\S]*Study/) },
    PLAN_REST_OF_DAY: { setup: async () => { await add('Essay', { estimated_minutes: 60, urgency_score: 5 }); await add('Sort files', { estimated_minutes: 120, urgency_score: 1 }); }, m: () => ({ relax_minutes: 60 }), ok: () => { expect(task('Essay').due_date).toBe('2026-12-28'); expect(task('Sort files').due_date).toBe('2026-12-29'); } },
    UPDATE_LAYOUT: { m: () => ({ hide: ['screen:habits'], screens: ['projects', 'inbox'], start: 'calendar' }), ok: () => expect(settings.get().layout).toMatchObject({ hiddenScreens: ['habits'], start: 'calendar', screens: ['today', 'projects', 'calendar', 'habits', 'inbox', 'review'] }) },
    USE_LAYOUT: { m: () => ({ layout: 'calm' }), ok: () => expect(workflowOf(settings.get().layout)).toBe('calm') },
  };
  /** Everything a person could notice: files (not history or save times), the layout and running timers. */
  const state = () => JSON.stringify([[...h.files.values()].filter((f) => !f.deleted && !f.path.startsWith('/_history/')).map((f) => [f.path, f.path.startsWith('/Journals/') ? f.content.replace(/habits: \{\}\n|habits:\n(?=---)/, '') : f.content]).filter(([p, c]) => !(p.startsWith('/Journals/') && !/^ {2}\w/m.test(c))).sort(), settings.get().layout, live().map(({ key, phase, total }) => [key, phase, total])]);

  it.each(Object.entries(cases))('%s', async (action, c) => {
    await c.setup?.();
    const before = state();
    const turn = await ask([{ action, ...c.m() }]);
    expect(turn.actions!.map((a) => [a.state, a.note])).toEqual([['applied', undefined]]);
    expect(turn.note).toBeUndefined();
    expect(turn.actions![0].label).not.toMatch(/undefined|null|\[object/);
    c.ok();
    const kind = CAPABILITIES[action as ActionName].kind;
    expect(!!turn.actions![0].undo).toBe(kind === 'change');
    if (kind === 'answer') return void expect(state()).toBe(before);
    expect(state()).not.toBe(before);
    await assistant.undo(turn.id, 'all');
    expect(turn.actions![0].state).toBe('undone');
    expect(state()).toBe(before);
  });

  it('Undo leaves later changes alone', async () => {
    const water = await ask([{ action: 'LOG_HABIT', habit: 'Drink water', value: 5 }]);
    const book = await ask([{ action: 'LOG_GOAL', goal: 'Read 20 books', amount: 1, note: 'first' }]);
    const cue = await ask([{ action: 'UPDATE_HABIT', habit: 'Read', payload: { cue: 'After tea' } }]);
    vi.setSystemTime(NOW.getTime() + 60_000);
    await svc.logHabit(habit('Read'), { value: true });
    await svc.changeGoal('Read 20 books', (g) => ({ ...g, log: [...g.log, { at: '2026-12-28 19:01:00', amount: 2, note: 'by hand' }] }));
    await svc.saveHabit({ ...habit('Drink water'), target: 6 });
    for (const t of [water, book, cue]) await assistant.undo(t.id, 'all');
    expect(habits().logs.get('2026-12-28')!.habits).toEqual({ read: true });
    expect(goals()['Read 20 books'].log.map((e) => e.note)).toEqual(['by hand']);
    expect(habit('Drink water').target).toBe(6);
    expect(habit('Read').cue).toBe('');
  });
});

describe('what people say', () => {
  it('“get healthier”: a goal, a linked habit made in the same reply, water, and a weekly review', async () => {
    const t = await ask([
      { action: 'CREATE_HABIT', payload: { name: 'Gym', per_week: 3 } },
      { action: 'CREATE_HABIT', payload: { name: 'Stay hydrated', target: 8, unit: 'glasses', remind: '08:00' } },
      { action: 'CREATE_GOAL', name: 'Get healthier', payload: { by: '2027-03-28', habit: 'Gym', milestones: ['First month'] } },
      { action: 'CREATE_TASK', payload: { title: 'Workout', project: 'Get healthier', due_date: '2026-12-29', due_time: '18:00', estimated_minutes: 45, timer: true } },
      { action: 'CREATE_TASK', payload: { title: 'Review my progress', project: 'Get healthier', repeat: 'weekly:sun', due_date: '2027-01-03' } },
    ]);
    expect(t.actions!.every((a) => a.state === 'applied')).toBe(true);
    expect(goals()['Get healthier'].habit).toBe(habit('Gym').id);
    expect(habit('Stay hydrated')).toMatchObject({ kind: 'count', target: 8, unit: 'glasses', remind: '08:00' });
    expect(task('Workout')).toMatchObject({ project: 'Get healthier', duration: 45, timer: true });
    const before = [...h.files.values()].filter((f) => !f.deleted).length;
    await assistant.undo(t.id, 'all');
    expect(goals()['Get healthier']).toBeUndefined();
    expect(habits().habits.map((x) => x.name)).toEqual(['Read', 'Drink water']);
    expect([...h.files.values()].filter((f) => !f.deleted).length).toBeLessThan(before);
  });
  it('“another glass”, “mark reading as done”, “I only managed a page”, “that was yesterday”', async () => {
    await ask([{ action: 'LOG_HABIT', habit: 'Drink water', value: 2 }]);
    const t = await ask([{ action: 'LOG_HABIT', habit: 'Drink water', add: 1 }, { action: 'LOG_HABIT', habit: 'read', value: 'done' }, { action: 'LOG_HABIT', habit: 'read', value: 'small', date: '2026-12-27' }]);
    expect(t.actions![0].answer).toBe('Drink water: 3 of 8 glasses');
    expect(habits().logs.get('2026-12-28')!.habits).toEqual({ drink_water: 3, read: true });
    expect(habits().logs.get('2026-12-27')!.habits).toEqual({ read: SMALL });
  });
  it('“I’m exhausted, leave me an hour”: keeps what they named, moves the demanding one', async () => {
    await add('Deep work', { estimated_minutes: 30, urgency_score: 5 });
    await add('Call mum', { estimated_minutes: 120, urgency_score: 1 });
    const t = await ask([{ action: 'PLAN_REST_OF_DAY', relax_minutes: 60, keep: [task('Call mum').id], move: [task('Deep work').id] }]);
    expect(task('Call mum').due_date).toBe('2026-12-28');
    expect(task('Deep work').due_date).toBe('2026-12-29');
    expect(t.actions![0].answer).toContain('Moved:\n• Deep work (30 min, tomorrow)');
    await assistant.undo(t.id, 'all');
    vi.setSystemTime(NOW.getTime() + 1000);
    await settings.update({ assistantAccess: { ...settings.get().assistantAccess, history: true } });
    await ask([]);
    expect(h.system).not.toContain('"put_off":'); // an undone plan isn't putting it off
  });
  it('a timer for something that isn’t a task yet', async () => {
    const t = await ask([{ action: 'START_TIMER', title: 'Tidy desk', minutes: 12 }]);
    expect(live()).toMatchObject([{ title: 'Tidy desk', total: 12 * 60_000 }]);
    await assistant.undo(t.id, 'all');
    expect(live()).toEqual([]);
    expect(task('Tidy desk')).toBeUndefined();
  });
  it('two timers on: asks which', async () => {
    await add('Bake');
    await timers.start(task('Study'), 10); await timers.start(task('Bake'), 10);
    const t = await ask([{ action: 'PAUSE_TIMER' }]);
    expect(t.text).toContain('More than one timer is on: Bake, Study. Say which one.');
    await ask([{ action: 'PAUSE_TIMER', target_id: task('Bake').id }]);
    expect(live().map((x) => [x.title, x.phase])).toEqual([['Study', 'running'], ['Bake', 'paused']]);
  });
  it('“make timers ring until I answer”', async () => {
    await ask([{ action: 'UPDATE_SETTINGS', payload: { timerRing: true } }]);
    expect(settings.get().timerRing).toBe(true);
  });
});

describe('never “Done” when it isn’t', () => {
  it('everything refused: the app’s words, not the model’s', async () => {
    const before = [...h.files.keys()];
    const t = await ask([{ action: 'CREATE_HOLIDAY' }, { action: 'LOG_HABIT', habit: 'Yoga', value: 'done' }], 'Done! I’ve logged your yoga.');
    expect(t.text).toBe('I couldn’t do that. Hacer has no “create holiday”. There’s no habit called “Yoga”.');
    expect(t.note).toBe('Nothing was changed.');
    expect(t.text).not.toContain('Done');
    expect([...h.files.keys()]).toEqual(before);
  });
  it('some of it failed: says which, and tells the model next time', async () => {
    const t = await ask([{ action: 'CREATE_TASK', payload: { title: 'Buy mat' } }, { action: 'RESUME_HABIT', habit: 'Read' }], 'Done, both!');
    expect(t.note).toBe('One thing wasn’t done: Read isn’t paused.');
    h.reply = JSON.stringify({ chat_reply: 'ok', mutations: [] });
    await assistant.send('and now?');
    expect(h.sent.some((m) => m.content.includes('failed: Read isn’t paused.'))).toBe(true);
  });
  it('claims a change without asking for one', async () => {
    expect((await ask([], 'Done! I’ve created your habit.')).note).toBe('Nothing was changed.');
    expect((await ask([], 'You have one task left today.')).note).toBeUndefined();
    expect(honestReply('You’ve done well', { ok: 0, waiting: 0, failed: [], refused: [] }).note).toBeUndefined();
  });
  it('suggest-only: changes wait, lookups don’t', async () => {
    await settings.update({ assistantAutoApply: false });
    const t = await ask([{ action: 'DELETE_HABIT', habit: 'Read' }, { action: 'GET_TIMERS' }], 'Shall I?');
    expect(t.actions!.map((a) => a.state)).toEqual(['proposed', 'applied']);
    expect(habit('Read')).toBeTruthy();
  });
});

describe('what it can see', () => {
  it('real lengths and timers, so four 45-minute tasks are three hours', async () => {
    await add('Class', { estimated_minutes: 30, duration: 45, due_time: '20:00', timer: true });
    const m = minimizeTasks(tasks(), NOW);
    expect(m.map((x) => x.min)).toEqual([45, 45]);
    expect(m.find((x) => x.title === 'Class')!.timer).toBe(true);
  });
  it('habits, goals, templates, timers, the plan and the layout, with the app’s numbers', async () => {
    await svc.logHabit(habit('Drink water'), { value: 5 });
    await svc.changeGoal('Read 20 books', (g) => ({ ...g, log: [{ at: '2026-12-01 10:00:00', amount: 8, note: 'secret note' }] }));
    await timers.start(task('Study'), 45);
    await ask([]);
    for (const x of ['"today":"5 of 8"', '"progress":"8 of 20 books","percent":40', '"milestones_to_go":["Reach five books"]', '"name":"Packing","items":["Passport","Socks"]', '"left":"45:00"', '"planned_minutes":45', '"opens_on":"today"']) expect(h.system).toContain(x);
    expect(h.system).not.toContain('secret note');
  });
  it('how you work and your calendar only when you allow it; private notes never', async () => {
    h.files.set('/Private_Notes/x.md.enc', { path: '/Private_Notes/x.md.enc', content: 'PRIVATE', rev: null, dirty: false, deleted: false, mtime: 0 });
    h.events = [{ start: new Date('2026-12-28T20:00'), end: new Date('2026-12-28T21:00'), title: 'Dinner with Sam' }];
    const old = (await add('Mow the lawn'))!;
    await svc.setStatus(old.path, 'done', false);
    await ask([]);
    const free = () => Number(/"free_minutes":(\d+)/.exec(h.system)![1]);
    const without = free();
    expect(h.system).not.toMatch(/Dinner with Sam|Mow the lawn|PRIVATE/);
    expect(h.system).toContain('Hidden from you by the user\'s choice: how you work, calendar');
    await settings.update({ assistantAccess: { habits: true, goals: true, history: true, calendar: true } });
    await ask([]);
    expect(h.system).toContain('Dinner with Sam');
    expect(h.system).toContain('Mow the lawn');
    expect(without - free()).toBe(60);
    expect(h.system).not.toContain('PRIVATE');
  });
  it('habits and goals switched off: nothing about them goes out, and nothing changes them', async () => {
    await settings.update({ assistantAccess: { habits: false, goals: false, history: false, calendar: false } });
    const t = await ask([{ action: 'LOG_HABIT', habit: 'Read' }, { action: 'DELETE_GOAL', goal: 'Read 20 books' }]);
    expect(h.system).not.toMatch(/Drink water|one page|CREATE_HABIT|LOG_GOAL|"percent"/);
    expect(t.text).toContain('can’t see your habits. You can allow it in Settings › Assistant.');
    expect(goals()['Read 20 books']).toBeTruthy();
  });
  it('voice notes can log habits and use templates, and never touch settings or layout', async () => {
    h.reply = JSON.stringify({ summary: 'Packing and water', chat_reply: 'ok', mutations: [{ action: 'USE_TEMPLATE', template: 'packing' }, { action: 'LOG_HABIT', habit: 'Drink water', value: 4 }] });
    const id = await assistant.addVoice('I am going away so use my packing list, and I had four glasses of water', false);
    await vi.waitFor(() => expect(assistant.voice().find((v) => v.id === id)!.status).toBe('ready'));
    expect(h.system).toContain('Packing');
    expect(h.system).not.toMatch(/UPDATE_SETTINGS|UPDATE_LAYOUT/);
    await assistant.apply(id, 'all');
    expect(assistant.voice()[0].actions.map((a) => a.state)).toEqual(['applied', 'applied']);
    expect(habits().logs.get('2026-12-28')!.habits).toEqual({ drink_water: 4 });
  });
});

describe('the registry can’t fall behind the app', () => {
  const prompt = assistantSystemPrompt([], [], NOW, { settings: DEFAULT_SETTINGS });
  it('the model is told about every action, and each belongs to a feature', () => {
    for (const [name, c] of Object.entries(CAPABILITIES)) {
      expect(prompt, name).toContain(`"action":"${name}"`);
      expect(FEATURES[c.feature], name).toBeTruthy();
    }
    expect(voiceSystemPrompt([], [], NOW)).toContain('"action":"LOG_HABIT"');
  });
  it('only what can’t be undone waits for a tap', () => {
    expect((Object.keys(CAPABILITIES) as ActionName[]).filter((action) => needsTap({ action } as Mutation))).toEqual(['REMOVE_AI_KEY']);
  });
  it('every app setting is either open to the assistant or left out for a reason', () => {
    const keys = (o: object, at = ''): string[] => Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v) && !(`${at}${k}` in NOT_FOR_ASSISTANT) ? keys(v, `${at}${k}.`) : [`${at}${k}`]));
    const known = (k: string) => k in SETTING_SPECS || k.split('.').some((_, i, a) => a.slice(0, i + 1).join('.') in NOT_FOR_ASSISTANT) || Object.keys(SETTING_SPECS).some((s) => s.startsWith(`${k}.`));
    expect(keys(DEFAULT_SETTINGS).filter((k) => !known(k))).toEqual([]);
    for (const k of Object.keys(NOT_FOR_ASSISTANT)) expect(readSetting(DEFAULT_SETTINGS, k), k).not.toBeUndefined();
  });
  it('it can’t give itself more access', () => {
    expect(checkSettings({ assistantAccess: { history: true }, 'assistantAccess.history': true })).toEqual({});
    expect(Object.keys(ACCESS).sort()).toEqual(Object.keys(DEFAULT_SETTINGS.assistantAccess).sort());
  });
  it('it can open every page of Settings', () => {
    const page = readFileSync('src/ui/SettingsPage.tsx', 'utf8');
    const ids = [...page.slice(page.indexOf('const GROUPS')).matchAll(/^ {2}\{ id: '(\w+)'/gm)].map((m) => m[1]);
    expect(ids).toContain('customise');
    expect(ids.sort()).toEqual(Object.keys(SETTINGS_SECTIONS).sort());
  });
  it('odd input never gets through or throws', () => {
    for (const action of Object.keys(CAPABILITIES))
      for (const junk of [{}, { payload: null }, { payload: [] }, { payload: 'x', habit: 5, goal: {}, template: [] }, { target_id: '__proto__', name: '../../etc', minutes: -5, value: 'NaN', hide: 'all', layout: 'constructor' }]) {
        const r = parseAssistantReply(JSON.stringify({ chat_reply: 'x', mutations: [{ action, ...junk }] }), new Set(['t1']), undefined, NOW, { habits: [], goals: [], templates: [], projects: [] })!;
        expect(r.mutations.length + r.refused.length, action).toBe(1);
      }
    for (const action of ['__proto__', 'constructor', 'toString']) expect(parseAssistantReply(JSON.stringify({ chat_reply: 'x', mutations: [{ action }] }), new Set())!.mutations).toEqual([]);
  });
});

describe('the morning briefing knows about habits and goals too', () => {
  it('sends a line for each, only if the assistant may see them', async () => {
    const llm = await import('../src/ai/llm');
    const { keyVault } = await import('../src/ai/keyVault');
    const { morningBriefing } = await import('../src/app/digest');
    expect(llm.DIGEST_EXTRAS).toBeTruthy();
    await keyVault.set('groq', 'gsk_test', false);
    await settings.update({ ai: { ...settings.get().ai, triageProvider: 'groq' } });
    const sent: string[] = [];
    vi.stubGlobal('fetch', async (_u: string, i: RequestInit) => (sent.push(JSON.parse(String(i.body)).messages.at(-1).content), new Response(JSON.stringify({ choices: [{ message: { content: 'Morning!' } }] }))));
    await morningBriefing(tasks(), true);
    expect(sent[0]).toContain('- Study · 45 min');
    expect(sent[0]).toContain('- Read · Every day · 0 days in a row · small version: one page');
    expect(sent[0]).toContain('- Read 20 books · 20 books to go');
    await settings.update({ assistantAccess: { habits: false, goals: false, history: false, calendar: false } });
    await morningBriefing(tasks(), true);
    expect(sent[1]).toContain('- Study');
    expect(sent[1]).not.toMatch(/Read|books/);
    await keyVault.remove('groq');
  });
});
