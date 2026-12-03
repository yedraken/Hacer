import { describe, expect, it } from 'vitest';
import {
  areaOf,
  createVault,
  exportPrivate,
  importPrivate,
  isLongDictation,
  isPrivateNotePath,
  minimizeTasks,
  mutationSummary,
  newNotePath,
  openNote,
  parseAssistantReply,
  parseQuickAdd,
  parseTaskFile,
  rewrapVault,
  sealNote,
  unlockVault,
  WrongPasswordError,
} from '../src/core';

describe('private notes (S32)', () => {
  it('seals with the public key and opens only with the password', async () => {
    const { vault, key } = await createVault('correct horse battery', 1000);
    const text = await sealNote(vault, { body: '# Idea\nsecret thought', created: 1, updated: 2 });
    expect(text.startsWith('HACER-NOTE v1\n')).toBe(true);
    expect(text).not.toContain('secret');
    const n = await openNote(key, '/Private_Notes/a.md.enc', text);
    expect(n.body).toBe('# Idea\nsecret thought');
    const again = await unlockVault(vault, 'correct horse battery');
    expect((await openNote(again, 'x', text)).updated).toBe(2);
    let err: unknown = null;
    await unlockVault(vault, 'wrong one').catch((e) => (err = e));
    expect(err instanceof WrongPasswordError).toBe(true);
  });

  it('changing the password keeps old notes readable; keystore export round-trips', async () => {
    const { vault, key } = await createVault('first password', 1000);
    const text = await sealNote(vault, { body: 'x', created: 1, updated: 1 });
    const v2 = await rewrapVault(vault, key, 'second password');
    const k2 = await unlockVault(v2, 'second password');
    expect((await openNote(k2, 'p', text)).body).toBe('x');
    const k3 = await importPrivate(await exportPrivate(k2));
    expect((await openNote(k3, 'p', text)).body).toBe('x');
  });

  it('lives outside the task areas', () => {
    const p = newNotePath('abc');
    expect(isPrivateNotePath(p)).toBe(true);
    expect(areaOf(p)).toBe('private');
  });
});

describe('assistant (S33)', () => {
  const t = parseTaskFile('/Inbox/Report.md', '---\nid: t1\ntitle: Write report\nstatus: todo\nestimated_minutes: 60\nurgency_score: 3\ncategory: Work\ntags: []\ndue_date: "2026-12-03"\nassignee: ""\n---\nLong private body text\n- [ ] outline\n', () => 'x');

  it('minimizes tasks without note bodies', () => {
    const m = minimizeTasks([t], new Date('2026-12-03T10:00'));
    expect(m[0]).toMatchObject({ id: 't1', title: 'Write report', state: 'today', min: 60, steps: ['outline'] });
    expect(JSON.stringify(m)).not.toContain('Long private body');
  });

  it('validates mutations and drops unknown targets', () => {
    const r = parseAssistantReply(
      '```json\n{"chat_reply":"Done.","mutations":[{"action":"CREATE_TASK","payload":{"title":"Prep for marketing meeting","estimated_minutes":15,"pipeline_state":"today"}},{"action":"APPEND_SUBTASKS","target_id":"t1","payload":["Review metrics","Draft slides"]},{"action":"COMPLETE_TASK","target_id":"nope"},{"action":"DELETE_TASK","target_id":"t1"}]}\n```',
      new Set(['t1']),
    )!;
    expect(r.chat_reply).toBe('Done.');
    expect(r.mutations).toHaveLength(2);
    expect(r.mutations[0]).toMatchObject({ action: 'CREATE_TASK', payload: { title: 'Prep for marketing meeting', estimated_minutes: 15, pipeline_state: 'today' } });
    expect(r.dropped).toBe(2);
    expect(mutationSummary(r.mutations)).toBe('Created 1 task, changed 1');
  });

  it('rejects bad dates and paths', () => {
    const r = parseAssistantReply('{"chat_reply":"ok","mutations":[{"action":"UPDATE_TASK","target_id":"t1","payload":{"due_date":"tomorrow","project":"../etc","urgency_score":9}}]}', new Set(['t1']))!;
    expect(r.mutations).toHaveLength(0);
    expect(r.dropped).toBe(1);
  });

  it('long dictation goes to AI sorting, short commands do not', () => {
    expect(isLongDictation('call Ana tomorrow at 3')).toBe(false);
    expect(isLongDictation('ok so tomorrow I need to call the plumber about the boiler and also book the car in for its MOT and remind me to pay the council tax')).toBe(true);
  });
});

describe('quick-add fixes (round 4)', () => {
  const now = new Date('2026-12-03T23:10');
  it('repeat phrases', () => {
    expect(parseQuickAdd('bins every thursday evening', now)).toMatchObject({ title: 'bins', recurrence: 'weekly:thu', time: '18:00' });
    expect(parseQuickAdd('standup weekdays 9:30', now)).toMatchObject({ title: 'standup', recurrence: 'weekdays', time: '09:30' });
    expect(parseQuickAdd('pay rent monthly:1', now)).toMatchObject({ title: 'pay rent', recurrence: 'monthly:1' });
  });
  it('evening plans are pm', () => {
    expect(parseQuickAdd('dinner at 8', now).time).toBe('20:00');
    expect(parseQuickAdd('run at 8', now).time).toBe('08:00');
  });
});
