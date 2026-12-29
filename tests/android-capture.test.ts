import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { captureSweep } from '../src/app/androidCaptures';
import { createLocalDb } from '../src/storage/repo.dexie';

const reply = (id: string) => ({ id, text: 'Buy milk', source: 'typed' as const });

function inbox() {
  const items = [reply('first')];
  const queue = {
    pendingCaptures: async () => ({ items: [...items] }),
    acknowledgeCapture: async ({ id }: { id: string }) => {
      if (items[0]?.id !== id) throw new Error('Unexpected acknowledgement');
      items.shift();
    },
  };
  return { items, queue };
}

describe('Android quick capture', () => {
  it('serialises simultaneous wake-ups and picks up another reply during the save', async () => {
    const { items, queue } = inbox();
    const saved: string[] = [];
    const sweep = captureSweep(queue, async ({ id }) => {
      saved.push(id);
      if (id === 'first') {
        items.push(reply('second'));
        void sweep();
      }
    }, () => { throw new Error('Unexpected queue failure'); });
    await Promise.all([sweep(), sweep(), sweep()]);
    expect(saved).toEqual(['first', 'second']);
    expect(items).toEqual([]);
  });

  it('keeps the failed reply and the rest of the queue for retry', async () => {
    const { items, queue } = inbox();
    items.push(reply('second'));
    const saved: string[] = [];
    let failures = 0;
    const sweep = captureSweep(queue, async ({ id }) => {
      if (!failures) throw new Error('Storage unavailable');
      saved.push(id);
    }, () => { failures++; });
    await sweep();
    expect(items.map((item) => item.id)).toEqual(['first', 'second']);
    expect(failures).toBe(1);
    await sweep();
    expect(saved).toEqual(['first', 'second']);
    expect(items).toEqual([]);
  });

  it('survives a lost acknowledgement after triage without swallowing identical new tasks', async () => {
    const db = createLocalDb('android-reply-retry');
    const capture = { raw: 'Buy milk', project: 'Inbox', createdAt: 1, source: 'typed' as const };
    try {
      await db.captures.put({ ...capture, id: 'one' }, 'first');
      expect((await db.captures.all()).map((c) => c.id)).toEqual(['one']);
      await db.captures.remove('one');
      await db.captures.put({ ...capture, id: 'retry' }, 'first');
      await db.captures.put({ ...capture, id: 'two' }, 'second');
      expect((await db.captures.all()).map((c) => c.id)).toEqual(['two']);
    } finally {
      await db.destroy();
    }
  });
});
