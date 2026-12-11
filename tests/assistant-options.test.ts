// The AI assistant can set everything the task sheet can: repeats, reminders, must-not-miss,
// status, snooze, category, waits-for. "Remind me every Monday" is ONE repeating task.
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/app/settings';
import { TaskService } from '../src/app/taskService';
import { assistantSystemPrompt, describeMutation, parseAssistantReply, parseRec, parseTaskFile, reminderValue, repeatRule, repeatStart, serializeTask, voiceSystemPrompt } from '../src/core';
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
