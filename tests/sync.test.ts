// Mirror + encryption against an in-memory cloud (no network).
import { describe, expect, it } from 'vitest';
import { merge3, parseTaskFile, serializeTask } from '../src/core';
import type { FileStore, KeyValue, LocalFile } from '../src/storage/repo';
import { ConflictError, NotFoundError, type ListResult, type StorageAdapter } from '../src/storage/storageAdapter';
import { decryptText, encryptText, isEncrypted, newConfig } from '../src/sync/crypto';
import { Mirror, type Codec } from '../src/sync/mirror';

class FakeCloud implements StorageAdapter {
  name = 'fake';
  files = new Map<string, { path: string; content: string; rev: number; t: number }>();
  log: { seq: number; path: string; deleted: boolean }[] = [];
  seq = 0;
  async isConnected() { return true; }
  async disconnect() {}
  async createFolder() {}
  async waitForChanges() { return { changes: false }; }
  private bump(path: string, deleted: boolean) { this.log.push({ seq: ++this.seq, path, deleted }); }
  async list(cursor: string | null): Promise<ListResult> {
    const since = cursor ? Number(cursor) : 0;
    const r: ListResult = { files: [], deleted: [], folders: [], cursor: String(this.seq), reset: !cursor };
    if (!cursor) for (const f of this.files.values()) r.files.push({ path: f.path, rev: String(f.rev), serverModified: f.t });
    else for (const e of this.log.filter((l) => l.seq > since)) {
      const f = this.files.get(e.path.toLowerCase());
      if (e.deleted || !f) r.deleted.push(e.path.toLowerCase());
      else r.files.push({ path: f.path, rev: String(f.rev), serverModified: f.t });
    }
    return r;
  }
  async download(path: string) { const f = this.files.get(path.toLowerCase()); if (!f) throw new NotFoundError(path); return { content: f.content, rev: String(f.rev) }; }
  async upload(path: string, content: string, rev: string | null) {
    const f = this.files.get(path.toLowerCase());
    if ((rev === null && f) || (rev !== null && (!f || String(f.rev) !== rev))) throw new ConflictError(path);
    const n = { path, content, rev: (f?.rev ?? 0) + 1, t: Date.now() };
    this.files.set(path.toLowerCase(), n); this.bump(path, false); return { rev: String(n.rev) };
  }
  async remove(path: string, rev?: string | null) {
    const f = this.files.get(path.toLowerCase()); if (!f) throw new NotFoundError(path);
    if (rev && String(f.rev) !== rev) throw new ConflictError(path);
    this.files.delete(path.toLowerCase()); this.bump(path, true);
  }
}

function device() {
  const files = new Map<string, LocalFile>(); const kv = new Map<string, unknown>();
  const store: FileStore = {
    all: async () => [...files.values()], get: async (p) => files.get(p), put: async (f) => void files.set(f.path, f),
    bulkPut: async (fs) => fs.forEach((f) => files.set(f.path, f)), remove: async (p) => void files.delete(p), subscribe: () => () => {},
    modifyAll: async (change) => { const r = change([...files.values()]); r.forget?.forEach((p) => files.delete(p)); r.put.forEach((f) => files.set(f.path, f)); },
    modify: async (p, change) => { const r = change(files.get(p)); if (r === null) files.delete(p); else if (r) files.set(p, r); },
  };
  const kvs: KeyValue = { get: async <T,>(k: string) => kv.get(k) as T, set: async (k, v) => void kv.set(k, v), del: async (k) => void kv.delete(k) };
  return { files, store, kvs };
}
const task = (title: string, id = title) => serializeTask({ ...parseTaskFile(`/Inbox/${title}.md`, '', () => id), title, notes: '', subtasks: [] });
const local = (path: string, content: string): LocalFile => ({ path, content, rev: null, dirty: true, deleted: false, mtime: Date.now() });

describe('mirror', () => {
  it('two devices converge; edits and deletes propagate; drops are claimed once', async () => {
    const cloud = new FakeCloud();
    const drops: string[] = [];
    const A = device(), B = device();
    const mk = (d: ReturnType<typeof device>) => new Mirror({ adapter: cloud, files: d.store, kv: d.kvs, useLongpoll: false, onDrop: async (t) => void drops.push(t) });
    const ma = mk(A), mb = mk(B);
    await A.store.put(local('/Inbox/Call Dave.md', task('Call Dave')));
    await ma.start(); await mb.start();
    expect([...B.files.keys()]).toEqual(['/Inbox/Call Dave.md']);
    // B edits, A pulls
    const f = B.files.get('/Inbox/Call Dave.md')!;
    await B.store.put({ ...f, content: f.content.replace('status: "todo"', 'status: "done"'), dirty: true, mtime: Date.now() });
    await mb.sync(); await ma.sync();
    expect(A.files.get('/Inbox/Call Dave.md')!.content).toContain('status: "done"');
    // A deletes, B pulls
    const fa = A.files.get('/Inbox/Call Dave.md')!;
    await A.store.put({ ...fa, deleted: true, dirty: false });
    await ma.sync(); await mb.sync();
    expect(B.files.size).toBe(0);
    // Zapier drop: both devices sync, only one claims it
    await cloud.upload('/Inbox_Drops/slack.txt', 'Reply to Sam in #general', null);
    await Promise.all([ma.sync(), mb.sync()]);
    expect(drops).toEqual(['Reply to Sam in #general']);
    expect(cloud.files.has('/inbox_drops/slack.txt')).toBe(false);
  });

  it('same new file name on two devices keeps both', async () => {
    const cloud = new FakeCloud();
    const A = device(), B = device();
    const opts = (d: ReturnType<typeof device>) => ({ adapter: cloud, files: d.store, kv: d.kvs, useLongpoll: false, onDrop: async () => {} });
    await A.store.put(local('/Inbox/Buy milk.md', task('Buy milk', 'a1')));
    await B.store.put(local('/Inbox/Buy milk.md', task('Buy milk', 'b1')));
    const ma = new Mirror(opts(A)); await ma.start();
    const mb = new Mirror(opts(B)); await mb.start();
    expect([...cloud.files.keys()].sort()).toEqual(['/inbox/buy milk (2).md', '/inbox/buy milk.md']);
  });

  it('with encryption the cloud only holds ciphertext, and another device reads it', async () => {
    const cloud = new FakeCloud();
    const { key } = await newConfig('a long shared passphrase');
    const codec: Codec = { encode: (s) => encryptText(key, s), decode: (s) => (isEncrypted(s) ? decryptText(key, s) : Promise.resolve(s)) };
    const A = device(), B = device();
    await A.store.put(local('/Inbox/abc123.md', task('Secret surprise party', 'abc123')));
    await new Mirror({ adapter: cloud, files: A.store, kv: A.kvs, useLongpoll: false, onDrop: async () => {}, codec }).start();
    const stored = [...cloud.files.values()][0].content;
    expect(isEncrypted(stored)).toBe(true);
    expect(stored).not.toContain('Secret');
    await new Mirror({ adapter: cloud, files: B.store, kv: B.kvs, useLongpoll: false, onDrop: async () => {}, codec }).start();
    expect(B.files.get('/Inbox/abc123.md')!.content).toContain('Secret surprise party');
  });

  it('switching drives uploads a full copy to the new one', async () => {
    const one = new FakeCloud(), two = new FakeCloud();
    const A = device();
    A.files.set('/Inbox/Call Dave.md', local('/Inbox/Call Dave.md', task('Call Dave')));
    const m = new Mirror({ adapter: one, files: A.store, kv: A.kvs, useLongpoll: false, onDrop: async () => {} });
    await m.start();
    expect(one.files.size).toBe(1);
    await m.switchAdapter(two);
    await m.start();
    expect([...two.files.keys()]).toEqual(['/inbox/call dave.md']);
  });

  it('keeps a tick when the first upload meets an open copy with the same ID, even after retry', async () => {
    for (const retry of [false, true]) {
      const cloud = new FakeCloud();
      const path = '/Inbox/Report.md';
      const d = device();
      const open = parseTaskFile(path, task('Report'), () => 'Report');
      const done = serializeTask({ ...open, status: 'done', completed_at: '2026-12-01T10:00:00Z', pipeline_state: 'done' });
      await cloud.upload(path, serializeTask({ ...open, pipeline_state: 'inbox', notes: 'Cloud note' }), null);
      await d.store.put({ ...local(path, done), base: retry ? done : undefined });
      const mirror = new Mirror({ adapter: cloud, files: d.store, kv: d.kvs, useLongpoll: false, onDrop: async () => {} });
      await mirror.start();
      await mirror.sync();
      const remote = (await cloud.download(path)).content;
      expect(d.files.get(path)!.content).toBe(remote);
      expect(parseTaskFile(path, remote, () => '')).toMatchObject({
        status: 'done', completed_at: '2026-12-01T10:00:00Z', pipeline_state: 'done', notes: 'Cloud note',
      });
    }
  });

  it('merges a concurrent reschedule without letting its pipeline reopen the task, and respects Undo', () => {
    const path = '/Inbox/Report.md';
    const taskFile = parseTaskFile(path, task('Report'), () => 'Report');
    const original = serializeTask({ ...taskFile, pipeline_state: 'inbox' });
    const done = serializeTask({ ...taskFile, status: 'done', completed_at: '2026-12-01T10:00:00Z', pipeline_state: 'done' });
    const later = serializeTask({ ...taskFile, due_date: '2030-01-01', pipeline_state: 'later' });
    for (const merged of [merge3(original, later, done), merge3(original, done, later), merge3(null, later, done)]) {
      expect(parseTaskFile(path, merged, () => '')).toMatchObject({
        status: 'done', completed_at: '2026-12-01T10:00:00Z', pipeline_state: 'done', due_date: '2030-01-01',
      });
    }
    for (const reopened of [merge3(done, done, original), merge3(done, original, done)]) {
      expect(parseTaskFile(path, reopened, () => '')).toMatchObject({ status: 'todo', completed_at: null, pipeline_state: 'inbox' });
    }
  });

  it('both devices edit the same task offline: fields merge', async () => {
    const cloud = new FakeCloud();
    const A = device(), B = device();
    const mk = (d: ReturnType<typeof device>) => new Mirror({ adapter: cloud, files: d.store, kv: d.kvs, useLongpoll: false, onDrop: async () => {} });
    const ma = mk(A), mb = mk(B);
    await A.store.put(local('/Inbox/Report.md', task('Report')));
    await ma.start(); await mb.start();
    const fa = A.files.get('/Inbox/Report.md')!;
    const fb = B.files.get('/Inbox/Report.md')!;
    await A.store.put({ ...fa, content: fa.content.replace('urgency_score: 1', 'urgency_score: 5'), dirty: true, mtime: Date.now() });
    await B.store.put({ ...fb, content: fb.content.replace(/estimated_minutes: \d+/, 'estimated_minutes: 60'), dirty: true, mtime: Date.now() });
    await ma.sync(); await mb.sync(); await ma.sync();
    for (const d of [A, B]) {
      const c = d.files.get('/Inbox/Report.md')!.content;
      expect(c).toContain('urgency_score: 5');
      expect(c).toContain('estimated_minutes: 60');
    }
  });
});
