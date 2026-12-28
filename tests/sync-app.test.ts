// Two copies of the real app (TaskService) syncing through one drive.
import { describe, expect, it, vi } from 'vitest';
vi.mock('../src/app/cards', () => ({ cardStore: { add: async () => undefined, remove: async () => undefined } }));
import { DEFAULT_SETTINGS } from '../src/app/settings';
import { TaskService } from '../src/app/taskService';
import type { Capture, LocalDb, LocalFile } from '../src/storage/repo';
import { ConflictError, NotFoundError, type ListResult, type StorageAdapter } from '../src/storage/storageAdapter';
import { Mirror } from '../src/sync/mirror';

function makeCloud(): StorageAdapter {
  const files = new Map<string, { path: string; content: string; rev: string }>(); const log: string[] = []; let n = 0;
  return {
    name: 'cloud', isConnected: async () => true, disconnect: async () => {}, createFolder: async () => {}, waitForChanges: async () => ({ changes: false }),
    async list(cursor) {
      const r: ListResult = { files: [], deleted: [], folders: [], cursor: String(log.length), reset: !cursor };
      for (const p of cursor ? new Set(log.slice(+cursor)) : files.keys()) { const f = files.get(p); if (f) r.files.push({ path: f.path, rev: f.rev, serverModified: Date.now() }); else r.deleted.push(p); }
      return r;
    },
    async download(p) { const f = files.get(p.toLowerCase()); if (!f) throw new NotFoundError(p); return { ...f }; },
    async upload(p, content, rev) { const f = files.get(p.toLowerCase()); if (rev === null ? f : f?.rev !== rev) throw new ConflictError(p); files.set(p.toLowerCase(), { path: p, content, rev: String(++n) }); log.push(p.toLowerCase()); return { rev: String(n) }; },
    async remove(p, rev) { const f = files.get(p.toLowerCase()); if (!f) throw new NotFoundError(p); if (rev && f.rev !== rev) throw new ConflictError(p); files.delete(p.toLowerCase()); log.push(p.toLowerCase()); },
  };
}

function app(cloud: StorageAdapter) {
  const files = new Map<string, LocalFile>(); const caps = new Map<string, Capture>(); const kv = new Map<string, unknown>();
  const db = {
    files: { all: async () => [...files.values()], get: async (p: string) => files.get(p), put: async (f: LocalFile) => void files.set(f.path, f), bulkPut: async (fs: LocalFile[]) => fs.forEach((f) => files.set(f.path, f)), remove: async (p: string) => void files.delete(p), subscribe: () => () => {},
      modifyAll: async (change: (now: LocalFile[]) => { put: LocalFile[]; forget?: string[] }) => { const r = change([...files.values()]); r.forget?.forEach((p) => files.delete(p)); r.put.forEach((f) => files.set(f.path, f)); },
      modify: async (p: string, fn: (f?: LocalFile) => LocalFile | null | undefined) => { const r = fn(files.get(p)); if (r === null) files.delete(p); else if (r) files.set(p, r); } },
    captures: { all: async () => [...caps.values()], put: async (c: Capture) => void caps.set(c.id, c), remove: async (id: string) => void caps.delete(id), subscribe: () => () => {} },
    kv: { get: async <T,>(k: string) => kv.get(k) as T, set: async (k: string, v: unknown) => void kv.set(k, v), del: async (k: string) => void kv.delete(k) },
    destroy: async () => {},
  } as LocalDb;
  const svc = new TaskService(db, () => ({ ...DEFAULT_SETTINGS, sorting: 'offline-only', calendarMode: 'off', quickDo: false, focusLimit: 10 }), () => {}, true, () => false);
  return { svc, files, mirror: new Mirror({ adapter: cloud, files: db.files, kv: db.kv, useLongpoll: false, onDrop: async () => {} }) };
}

async function pair() {
  const cloud = makeCloud(); const phone = app(cloud); const laptop = app(cloud);
  const t = (await (await phone.svc.capture('write the report', 'typed', { snackbar: false }))!.done)!;
  await phone.svc.update(t.path, { subtasks: [{ text: 'outline', done: false }, { text: 'draft', done: false }, { text: 'check', done: false }] });
  await phone.mirror.start(); await laptop.mirror.start();
  const both = async () => { await phone.mirror.sync(); await laptop.mirror.sync(); await phone.mirror.sync(); };
  return { phone, laptop, path: t.path, both };
}

describe('two devices, the real app', () => {
  it('different changes to one task are both kept', async () => {
    const { phone, laptop, path, both } = await pair();
    await phone.svc.update(path, { due_date: '2027-01-05', due_part: 'before_bed' });
    await laptop.svc.update(path, { urgency_score: 5, tags: ['work'] });
    await both();
    for (const d of [phone, laptop]) expect(await d.svc.get(path)).toMatchObject({ due_date: '2027-01-05', due_part: 'before_bed', urgency_score: 5, tags: ['work'] });
  });
  it('different steps ticked on each are both ticked, with no doubled steps', async () => {
    const { phone, laptop, path, both } = await pair();
    const tick = async (d: typeof phone, i: number) => { const t = (await d.svc.get(path))!; await d.svc.update(path, { subtasks: t.subtasks.map((s, j) => (j === i ? { ...s, done: true } : s)) }); };
    await tick(phone, 0); await tick(laptop, 2); await both();
    for (const d of [phone, laptop]) expect((await d.svc.get(path))!.subtasks).toEqual([{ text: 'outline', done: true }, { text: 'draft', done: false }, { text: 'check', done: true }]);
  });
  it('done, deleted, renamed, moved and restored reach the other device', async () => {
    const { phone, laptop, path, both } = await pair();
    await laptop.svc.setStatus(path, 'done', false, { completeSubtasks: true }); await both();
    expect((await phone.svc.get(path))!.status).toBe('done');
    await phone.svc.setStatus(path, 'todo'); await phone.svc.update(path, { title: 'Write the big report', project: 'Work' }); await both();
    const moved = (await laptop.svc.allTasks()).filter((t) => t.title === 'Write the big report');
    expect(moved).toHaveLength(1); expect(moved[0].project).toBe('Work');
    await laptop.svc.remove(moved[0].path, false); await both();
    expect((await phone.svc.allTasks()).map((t) => t.title)).toEqual([]);
    expect(await phone.svc.binEntries()).toHaveLength(1);
  });
});
