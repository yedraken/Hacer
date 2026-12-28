// Templates (packing list and friends): reuse, editing, sync between two devices, encryption and backup.
import { describe, expect, it, vi } from 'vitest';
vi.mock('../src/app/cards', () => ({ cardStore: { add: async () => undefined, remove: async () => undefined } }));
import { DEFAULT_SETTINGS } from '../src/app/settings';
import { TaskService } from '../src/app/taskService';
import type { Capture, LocalDb, LocalFile } from '../src/storage/repo';
import { ConflictError, NotFoundError, type ListResult, type StorageAdapter } from '../src/storage/storageAdapter';
import { Mirror } from '../src/sync/mirror';
import { buildBackup, itemsFromText, parseBackup, parseTaskTemplate, serializeBackup, taskTemplates, templateNames } from '../src/core';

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

const names = (a: ReturnType<typeof app>) => taskTemplates([...a.files.values()]).map((t) => t.name);
const P = '/Templates/Workflows/Packing.md';

describe('templates', () => {
  it('adds a fresh Inbox task each time and never changes itself', async () => {
    const a = app(makeCloud());
    expect(await a.svc.saveTaskTemplate('Packing', ['Passport', 'Charger'])).toBe(P);
    const before = a.files.get(P)!.content;
    const one = (await a.svc.addFromTaskTemplate(P))!;
    expect(one).toMatchObject({ title: 'Packing', project: 'Inbox', due_date: null, subtasks: [{ text: 'Passport', done: false }, { text: 'Charger', done: false }] });
    await a.svc.toggleSubtask(one.path, 0);
    const two = (await a.svc.addFromTaskTemplate(P))!;
    expect(two.path).not.toBe(one.path);
    expect((await a.svc.get(two.path))!.subtasks.every((s) => !s.done)).toBe(true);
    expect((await a.svc.get(one.path))!.subtasks[0].done).toBe(true);
    expect(a.files.get(P)!.content).toBe(before);
    expect((await a.svc.allTasks()).length).toBe(2); // the template itself isn't a task
  });

  it('edits, renames, refuses a taken name, deletes', async () => {
    const a = app(makeCloud());
    await a.svc.saveTaskTemplate('Packing', ['Passport']);
    await a.svc.saveTaskTemplate('Gym/swim', ['Towel']);
    expect(names(a)).toEqual(['Gym/swim', 'Packing']);
    expect(await a.svc.saveTaskTemplate('packing', ['x'])).toBe(null);
    const gym = taskTemplates([...a.files.values()])[0].path;
    expect(await a.svc.saveTaskTemplate('Packing', ['x'], gym)).toBe(null);
    expect(await a.svc.saveTaskTemplate('PACKING', ['Passport', 'Socks'], P)).toBe(P);
    expect(names(a)).toEqual(['Gym/swim', 'PACKING']);
    const moved = (await a.svc.saveTaskTemplate('Holiday', ['Sun cream'], P))!;
    expect(names(a)).toEqual(['Gym/swim', 'Holiday']);
    await a.svc.removeTaskTemplate(moved);
    expect(names(a)).toEqual(['Gym/swim']);
  });

  it('syncs: new, edited on both devices, renamed and deleted', async () => {
    const cloud = makeCloud(); const phone = app(cloud); const laptop = app(cloud);
    await phone.svc.saveTaskTemplate('Packing', ['Passport', 'Charger', 'Socks']);
    await phone.mirror.start(); await laptop.mirror.start();
    const both = async () => { await phone.mirror.sync(); await laptop.mirror.sync(); await phone.mirror.sync(); };
    await both();
    expect(names(laptop)).toEqual(['Packing']);
    await phone.svc.saveTaskTemplate('Packing', ['Passport', 'Adapter', 'Charger', 'Socks'], P);
    await laptop.svc.saveTaskTemplate('Packing', ['Passport', 'Charger', 'Socks', 'Book'], P);
    await both();
    for (const d of [phone, laptop]) expect(taskTemplates([...d.files.values()])[0].items).toEqual(['Passport', 'Adapter', 'Charger', 'Socks', 'Book']);
    await laptop.svc.saveTaskTemplate('Holiday', ['Passport'], P);
    await laptop.mirror.sync(); await both();
    expect(names(phone)).toEqual(['Holiday']);
    await phone.svc.removeTaskTemplate('/Templates/Workflows/Holiday.md');
    await both();
    expect([names(phone), names(laptop)]).toEqual([[], []]);
  });

  it('is in the backup file and comes back the same', async () => {
    const a = app(makeCloud());
    await a.svc.saveTaskTemplate('Packing', ['Passport', 'Charger']);
    const back = parseBackup(serializeBackup(buildBackup([...a.files.values()])));
    expect(taskTemplates(Object.values(back.files))).toEqual([{ path: P, name: 'Packing', items: ['Passport', 'Charger'] }]);
  });

  it('reads pasted lists, workflows saved before, and hand-edited files', async () => {
    expect(itemsFromText('- [ ] Passport\n* Socks\n\n1. Keys\n• Book\n3 t-shirts\n  2x shoes ')).toEqual(['Passport', 'Socks', 'Keys', 'Book', '3 t-shirts', '2x shoes']);
    expect(parseTaskTemplate('/Templates/Workflows/Send invoice.md', '# Send invoice\n\n- [ ] Draft\n- [x] Send\n')).toMatchObject({ name: 'Send invoice', items: ['Draft', 'Send'] });
    expect(parseTaskTemplate('/Templates/Workflows/Renamed.md', '# Old\n- [ ] a')!.name).toBe('Renamed');
    const a = app(makeCloud());
    await a.svc.writeRaw(P, '# Packing\n\nCheck the weather first.\n\n- [ ] Passport\n');
    await a.svc.saveTaskTemplate('Packing', ['Passport', 'Hat'], P);
    expect(a.files.get(P)!.content).toBe('# Packing\n\nCheck the weather first.\n\n- [ ] Passport\n- [ ] Hat\n');
  });

  it('undoing a delete works after it has synced, and a name both devices picked keeps both lists', async () => {
    const cloud = makeCloud(); const phone = app(cloud); const laptop = app(cloud);
    await phone.mirror.start(); await laptop.mirror.start();
    const both = async () => { for (let i = 0; i < 2; i++) { await phone.mirror.sync(); await laptop.mirror.sync(); } };
    await phone.svc.saveTaskTemplate('Packing', ['Passport']); await laptop.svc.saveTaskTemplate('Packing', ['Tent']);
    await both();
    for (const d of [phone, laptop]) expect(names(d)).toEqual(['Packing', 'Packing (2)']);
    const content = phone.files.get(P)!.content;
    await phone.svc.removeTaskTemplate(P); await both();
    expect(names(laptop)).toEqual(['Packing (2)']);
    await phone.svc.writeRaw(P, content); await both();
    expect(names(laptop)).toEqual(['Packing', 'Packing (2)']);
  });

  it('stays out of the project templates list', () => {
    expect(templateNames([P, '/Templates/Events/Birthday.md', '/Templates/Launch/Plan.md'])).toEqual(['Launch']);
    expect(templateNames(['/Templates/Events/_project.yaml'])).toEqual(['Events']);
  });
});
