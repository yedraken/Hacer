// The AI assistant can set everything the task sheet can: repeats, reminders, must-not-miss,
// status, snooze, category, waits-for. "Remind me every Monday" is ONE repeating task.
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/app/settings';
import { TaskService } from '../src/app/taskService';
import { PROVIDER_ORDER } from '../src/ai/providers';
import { AI_PROVIDERS, SETTING_SPECS, assistantSystemPrompt, checkSettings, describeMutation, needsTap, parseAssistantReply, parseRec, parseTaskFile, readSetting, reminderValue, repeatRule, repeatStart, serializeTask, settingsPatch, voiceSystemPrompt } from '../src/core';
import type { Capture, CaptureStore, FileStore, KeyValue, LocalDb, LocalFile } from '../src/storage/repo';

// Suggestion cards live in the browser database (IndexedDB), which tests don't have; moving a task
// to the bin clears its cards.
vi.mock('../src/app/cards', () => ({ cardStore: { add: async () => undefined, remove: async () => undefined } }));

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

const makeService = () => {
  const db = makeDb();
  return { db, svc: new TaskService(db, () => ({ ...DEFAULT_SETTINGS, sorting: 'offline-only' }), () => {}, true, () => false) };
};

describe('assistant: repeats and reminders', () => {
  it('reads a weekly reminder as one repeating task', () => {
    const r = parseAssistantReply(
      JSON.stringify({ chat_reply: 'Done', mutations: [{ action: 'CREATE_TASK', payload: { title: 'Put the bins out', due_date: '2026-12-14', due_time: '09:00', repeat: 'weekly:mon', reminder: '0', must_not_miss: true } }] }),
      new Set(),
    )!;
    expect(r.mutations).toHaveLength(1);
    expect(r.mutations[0]).toMatchObject({ action: 'CREATE_TASK', payload: { repeat: 'weekly:mon', reminder: '0', must_not_miss: true } });
    expect(describeMutation(r.mutations[0], (id) => id)).toContain('repeats weekly on Mon');
  });

  it('accepts the file format and plain words for repeats', () => {
    expect(repeatRule('weekly:mon,thu')).toBe('weekly:mon,thu');
    expect(repeatRule('Weekly: Mon, Thu')).toBe('weekly:mon,thu');
    expect(repeatRule('every Monday')).toBe('weekly:mon');
    expect(repeatRule('every 2 weeks')).toBe('every:2w');
    expect(repeatRule('first monday of every month')).toBe('monthly:1mon');
    expect(repeatRule('whenever')).toBeUndefined();
    expect(parseRec(repeatRule('monthly:15'))).toEqual({ kind: 'monthly', day: 15 });
  });

  it('accepts reminders the app understands and nothing else', () => {
    expect(reminderValue('0')).toBe('0');
    expect(reminderValue('-15m')).toBe('-15m');
    expect(reminderValue('-1h')).toBe('-60m');
    expect(reminderValue('15 min before')).toBe('-15m');
    expect(reminderValue('off')).toBe('off');
    expect(reminderValue(null)).toBeNull();
    expect(reminderValue('2026-12-14 09:00:00')).toBe('2026-12-14T09:00');
    expect(reminderValue('09:00', '2026-12-14')).toBe('2026-12-14T09:00');
    expect(reminderValue('09:00')).toBeUndefined();
    expect(reminderValue('soon')).toBeUndefined();
  });

  it('validates the other task options', () => {
    const r = parseAssistantReply(
      JSON.stringify({ chat_reply: 'ok', mutations: [
        { action: 'UPDATE_TASK', target_id: 't1', payload: { repeat: null, reminder: 'off', status: 'doing', custom_status: 'Left voicemail', snooze_until: '2026-12-15T08:30', category: 'home', remove_tags: ['#Work'], waits_for: ['t2', 't1', 'nope'] } },
        { action: 'UPDATE_TASK', target_id: 't2', payload: { waits_for: ['nope'], status: 'done', category: 'Garden' } },
      ] }),
      new Set(['t1', 't2']),
    )!;
    expect(r.mutations).toHaveLength(1);
    expect(r.dropped).toBe(1);
    expect(r.mutations[0]).toMatchObject({ payload: { repeat: null, reminder: 'off', status: 'doing', custom_status: 'Left voicemail', snooze_until: '2026-12-15T08:30', category: 'Home', remove_tags: ['work'], waits_for: ['t2'] } });
  });

  it('starts a repeat on a day the rule allows', () => {
    const fri = new Date(2026, 11, 11, 7, 30); // Friday 07:30
    expect(repeatStart('weekly:mon', null, '09:00', fri)).toBe('2026-12-14');
    expect(repeatStart('weekly:fri', null, '09:00', fri)).toBe('2026-12-11');
    expect(repeatStart('weekly:fri', null, '07:00', fri)).toBe('2026-12-18'); // today's time has passed
    expect(repeatStart('weekly:mon', '2026-12-16', null, fri)).toBe('2026-12-21');
    expect(repeatStart('weekly', '2026-12-16', null, fri)).toBe('2026-12-16');
  });

  it('tells the model it can repeat and remind, with the default reminder', () => {
    const p = assistantSystemPrompt([], ['Inbox'], new Date(2026, 11, 11), { defaultReminder: 10 });
    expect(p).toContain('ONE task with "repeat"');
    expect(p).toContain('remind 10 min before');
    expect(voiceSystemPrompt([], ['Inbox'], new Date(2026, 11, 11), 'voice')).toContain('{"summary": "...", "chat_reply": "...",');
  });
});

describe('assistant: applying options to task files', () => {
  it('creates one repeating task with its reminder, and the next one carries both', async () => {
    const { svc } = makeService();
    const t = await svc.createStructured({ title: 'Put the bins out', due_date: '2026-12-16', due_time: '09:00', repeat: 'weekly:mon', reminder: '0', must_not_miss: true }, 'assistant');
    expect(t).toBeTruthy();
    const saved = await svc.get(t!.path);
    expect(saved).toMatchObject({ recurrence: 'weekly:mon', due_date: '2026-12-21', due_time: '09:00', reminder: '0' });
    expect(saved!.tags).toContain('nag');
    expect((await svc.allTasks()).filter((x) => x.status !== 'done')).toHaveLength(1);

    await svc.setStatus(t!.path, 'done', false);
    const next = (await svc.allTasks()).filter((x) => x.status !== 'done');
    expect(next).toHaveLength(1);
    expect(next[0]).toMatchObject({ recurrence: 'weekly:mon', reminder: '0', due_time: '09:00' });
    expect(new Date(`${next[0].due_date}T12:00`).getDay()).toBe(1);
  });

  it('changes repeats, reminders and the rest on an existing task', async () => {
    const { db, svc } = makeService();
    const base = parseTaskFile('/Inbox/Call Ana.md', '', () => 'call-ana');
    const blocker = parseTaskFile('/Inbox/Find number.md', '', () => 'find-number');
    for (const x of [{ ...base, title: 'Call Ana', due_date: '2026-12-16', tags: ['work'] }, { ...blocker, title: 'Find number' }])
      await db.files.put({ path: x.path, content: serializeTask(x), rev: null, dirty: false, deleted: false, mtime: Date.now() });

    let t = await svc.patchFromFields('/Inbox/Call Ana.md', { repeat: 'weekly:fri', reminder: '-15m', must_not_miss: true, status: 'doing', custom_status: 'Left voicemail', category: 'Home', remove_tags: ['work'], waits_for: ['find-number'], snooze_until: '2026-12-17T08:30' });
    expect(t).toMatchObject({ recurrence: 'weekly:fri', due_date: '2026-12-18', reminder: '-15m', status: 'doing', custom_status: 'Left voicemail', category: 'Home', blocked_by: ['find-number'] });
    expect(t!.tags).toEqual(['nag']);
    expect(t!.snoozed_until?.startsWith('2026-12-17T08:30')).toBe(true);

    t = await svc.patchFromFields('/Inbox/Call Ana.md', { repeat: null, reminder: 'off', must_not_miss: false, custom_status: null, waits_for: [], snooze_until: null });
    expect(t).toMatchObject({ recurrence: null, reminder: 'off', custom_status: null, snoozed_until: null, blocked_by: [] });
    expect(t!.tags).not.toContain('nag');
  });
});

describe('assistant: delete, calendar, places and app settings', () => {
  it('reads deletes, settings, keys, sync and settings sections', () => {
    const r = parseAssistantReply(
      JSON.stringify({ chat_reply: 'ok', mutations: [
        { action: 'DELETE_TASK', target_id: 't1' },
        { action: 'UPDATE_SETTINGS', payload: { theme: 'Night', focusLimit: '5', 'reminders.defaultBefore': 15, deviceId: 'x', 'calendarFeed.url': 'https://evil' } },
        { action: 'UPDATE_SETTINGS', payload: { focusLimit: 4 } },
        { action: 'SET_AI_KEY', provider: 'Groq' },
        { action: 'REMOVE_AI_KEY', payload: { provider: 'openai' } },
        { action: 'SET_AI_KEY', provider: 'skynet' },
        { action: 'SYNC_NOW' },
        { action: 'OPEN_SETTINGS', section: 'sync' },
        { action: 'OPEN_SETTINGS', section: 'nowhere' },
        { action: 'UPDATE_TASK', target_id: 't1', payload: { in_calendar: true, remind_at_place: 'Office' } },
      ] }),
      new Set(['t1']),
    )!;
    expect(r.mutations.map((m) => m.action)).toEqual(['DELETE_TASK', 'UPDATE_SETTINGS', 'SET_AI_KEY', 'REMOVE_AI_KEY', 'SYNC_NOW', 'OPEN_SETTINGS', 'OPEN_SETTINGS', 'UPDATE_TASK']);
    expect(r.dropped).toBe(2);
    expect(r.mutations[1]).toEqual({ action: 'UPDATE_SETTINGS', payload: { theme: 'night', focusLimit: 5, 'reminders.defaultBefore': 15 } });
    expect(r.mutations[2]).toEqual({ action: 'SET_AI_KEY', provider: 'groq' });
    expect(r.mutations[6]).toEqual({ action: 'OPEN_SETTINGS', section: 'help' });
    expect(r.mutations[7]).toMatchObject({ payload: { in_calendar: true, remind_at_place: 'Office' } });
    expect(needsTap(r.mutations[3])).toBe(true);
    expect(needsTap(r.mutations[0])).toBe(false);
    const labels = r.mutations.map((m) => describeMutation(m, (id) => `“${id}”`));
    expect(labels[0]).toContain('Delete “t1”');
    expect(labels[1]).toContain('Theme: night');
    expect(labels[3]).toContain('can’t be undone');
    expect(labels[7]).toContain('add to calendar');
  });

  it('only allows setting values the Settings screen allows', () => {
    expect(checkSettings({ 'digests.morning.days': ['mon', 'tue'], 'digests.morning.time': '07:30', 'zen.threshold': 500, 'ai.triageProvider': 'OpenAI', 'ai.models.groq': 'llama-3.3-70b-versatile', 'hotkeys.quickAdd': 'Ctrl + Shift + K', strictPrivacy: 'yes' })).toEqual({
      'digests.morning.days': [1, 2],
      'digests.morning.time': '07:30',
      'ai.triageProvider': 'openai',
      'ai.models.groq': 'llama-3.3-70b-versatile',
      'hotkeys.quickAdd': 'Ctrl+Shift+K',
    });
  });

  it('every setting the assistant can change exists in the app, and providers match', () => {
    for (const key of Object.keys(SETTING_SPECS)) {
      const where = key.startsWith('ai.models.') ? 'ai.models' : key;
      expect(readSetting(DEFAULT_SETTINGS, where), key).not.toBeUndefined();
    }
    expect(Object.keys(AI_PROVIDERS).sort()).toEqual([...PROVIDER_ORDER].sort());
  });

  it('changes nested settings without touching the current ones', () => {
    const cur = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as Record<string, unknown>;
    const patch = settingsPatch(cur, { 'reminders.defaultBefore': 30, 'digests.weekly.enabled': false, theme: 'night' });
    expect(patch.theme).toBe('night');
    expect(readSetting(patch, 'reminders.defaultBefore')).toBe(30);
    expect(readSetting(patch, 'reminders.insistent')).toBe(DEFAULT_SETTINGS.reminders.insistent);
    expect(readSetting(patch, 'digests.weekly.enabled')).toBe(false);
    expect(readSetting(patch, 'digests.morning.enabled')).toBe(true);
    expect(readSetting(cur, 'reminders.defaultBefore')).toBe(10);
  });

  it('shows the model this device’s settings, without other platforms’ ones', () => {
    const p = assistantSystemPrompt([], ['Inbox'], new Date(2026, 11, 11), { settings: DEFAULT_SETTINGS, platform: 'android', aiKeys: ['groq'], sync: { provider: 'dropbox', connected: true } });
    expect(p).toContain('reminders.defaultBefore = 10');
    expect(p).toContain('quickCaptureNotification');
    expect(p).not.toContain('autostart');
    expect(p).toContain('"action":"DELETE_TASK"');
    expect(p).toContain('SET_AI_KEY');
    expect(voiceSystemPrompt([], ['Inbox'], new Date(2026, 11, 11), 'voice', { settings: DEFAULT_SETTINGS })).not.toContain('UPDATE_SETTINGS');
  });

  it('moves a task to the bin and back, and sets a place reminder', async () => {
    const { svc } = makeService();
    const t = (await svc.createStructured({ title: 'Water the plants' }, 'assistant'))!;
    const bin = await svc.removeToBin(t.path, false);
    expect(bin).toBeTruthy();
    expect(await svc.get(t.path)).toBeNull();
    const back = await svc.restore(bin!);
    expect(back).toBe(t.path);
    const placed = await svc.setPlace(t.path, { type: 'place', name: 'Home', uri: 'geo:51.50000,-0.12000?q=Home&r=150' });
    expect(placed!.tags).toContain('remind-here');
    expect(placed!.chips).toEqual([{ type: 'place', name: 'Home', uri: 'geo:51.50000,-0.12000?q=Home&r=150' }]);
    const cleared = await svc.setPlace(t.path, null);
    expect(cleared!.tags).not.toContain('remind-here');
    expect(cleared!.chips).toEqual([]);
  });
});
