// Several devices, slow networks, and edits made while a sync is running. Every change must reach every
// device, for each kind of drive. `seed` makes a failure repeatable.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { contentRev, parseTaskFile, serializeTask } from '../src/core';
import { SingleFileSyncAdapter } from '../src/storage/fileSync';
import { GitHubAdapter, setGithubRepo, setGithubToken } from '../src/storage/github';
import type { FileStore, KeyValue, LocalFile } from '../src/storage/repo';
import { ConflictError, NotFoundError, type ListResult, type StorageAdapter } from '../src/storage/storageAdapter';
import { Mirror } from '../src/sync/mirror';
import { syncLog } from '../src/sync/syncLog';

const rng = (seed: number) => () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
let rand = rng(1);
const nap = (max = 4) => new Promise<void>((r) => setTimeout(r, rand() * max));

/** Dropbox-like: a numbered change log, revisions, conflicts. */
class CloudAdapter implements StorageAdapter {
  name = 'cloud';
  constructor(private c: { files: Map<string, { path: string; content: string; rev: string }>; log: string[]; n: number }) {}
  async isConnected() { return true; }
  async disconnect() {}
  async createFolder() {}
  async waitForChanges() { return { changes: false }; }
  async list(cursor: string | null): Promise<ListResult> {
    await nap();
    const r: ListResult = { files: [], deleted: [], folders: [], cursor: String(this.c.log.length), reset: !cursor };
    for (const p of cursor ? new Set(this.c.log.slice(Number(cursor))) : this.c.files.keys()) {
      const f = this.c.files.get(p);
      if (f) r.files.push({ path: f.path, rev: f.rev, serverModified: Date.now() });
      else r.deleted.push(p);
    }
    await nap();
    return r;
  }
  async download(path: string) { await nap(); const f = this.c.files.get(path.toLowerCase()); if (!f) throw new NotFoundError(path); const out = { content: f.content, rev: f.rev }; await nap(); return out; }
  async upload(path: string, content: string, rev: string | null) {
    await nap();
    const k = path.toLowerCase(); const f = this.c.files.get(k);
    if (rev === null ? f : !f || f.rev !== rev) throw new ConflictError(path);
    const next = String(++this.c.n);
    this.c.files.set(k, { path, content, rev: next }); this.c.log.push(k);
    await nap();
    return { rev: next };
  }
  async remove(path: string, rev?: string | null) {
    await nap();
    const k = path.toLowerCase(); const f = this.c.files.get(k);
    if (!f) throw new NotFoundError(path);
    if (rev && f.rev !== rev) throw new ConflictError(path);
    this.c.files.delete(k); this.c.log.push(k);
    await nap();
  }
}

/** Enough of GitHub's REST API for the real adapter. */
function fakeGitHub() {
  type Commit = { sha: string; parent: string | null; tree: Map<string, { sha: string; content: string }> };
  const commits = new Map<string, Commit>([['c0', { sha: 'c0', parent: null, tree: new Map() }]]);
  let head = 'c0'; let n = 0;
  const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const commit = (tree: Commit['tree']) => { const sha = `c${++n}`; commits.set(sha, { sha, parent: head, tree }); const parents = [{ sha: head }]; head = sha; return { sha, parents }; };
  const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    await nap();
    const url = new URL(String(input)); const p = decodeURIComponent(url.pathname).replace('/repos/me/tasks', '');
    const out = ((): Response => {
      if (p.startsWith('/git/ref/heads/')) return res(200, { object: { sha: head } });
      if (p.startsWith('/git/commits/')) return res(200, { committer: { date: new Date().toISOString() }, tree: { sha: `t-${p.split('/').pop()}` } });
      if (p.startsWith('/git/trees/t-')) return res(200, { tree: [...commits.get(p.slice(13))!.tree].map(([path, f]) => ({ path, type: 'blob', sha: f.sha })) });
      if (p.startsWith('/compare/')) {
        const [a, b] = p.slice(9).split('...').map((c) => commits.get(c)!.tree);
        const files = [...b].filter(([k, f]) => a.get(k)?.sha !== f.sha).map(([filename, f]) => ({ filename, status: a.has(filename) ? 'modified' : 'added', sha: f.sha }));
        return res(200, { status: 'ahead', files: [...files, ...[...a.keys()].filter((k) => !b.has(k)).map((filename) => ({ filename, status: 'removed', sha: '' }))] });
      }
      const path = p.replace('/contents/', ''); const tree = commits.get(head)!.tree; const cur = tree.get(path);
      if (!init?.method) return cur ? res(200, { content: b64(cur.content), sha: cur.sha, size: cur.content.length }) : res(404, { message: 'Not Found' });
      const body = JSON.parse(String(init.body)) as { sha?: string; content: string };
      if (init.method === 'DELETE') {
        if (!cur) return res(404, { message: 'Not Found' });
        if (cur.sha !== body.sha) return res(409, { message: 'does not match' });
        const next = new Map(tree); next.delete(path); return res(200, { commit: commit(next) });
      }
      if (cur && !body.sha) return res(422, { message: "\"sha\" wasn't supplied." });
      if (body.sha && cur?.sha !== body.sha) return res(409, { message: `${path} does not match ${body.sha}` });
      const content = Buffer.from(body.content, 'base64').toString('utf8'); const sha = `b${contentRev(content)}`;
      const c = commit(new Map(tree).set(path, { sha, content })); return res(cur ? 200 : 201, { content: { sha }, commit: c });
    })();
    await nap();
    return out;
  };
}

const drives: Record<string, () => () => StorageAdapter> = {
  'cloud (Dropbox-style)': () => { const c = { files: new Map(), log: [], n: 0 }; return () => new CloudAdapter(c); },
  GitHub: () => { globalThis.fetch = fakeGitHub() as typeof fetch; return () => new GitHubAdapter(); },
  'backup file': () => { let disk: string | null = null; return () => new SingleFileSyncAdapter({ read: async () => disk, write: async (s) => void (disk = s) }); },
};

const fresh = (id: string) => serializeTask({ ...parseTaskFile(`/Inbox/${id}.md`, '', () => id), title: id, notes: 'start', subtasks: [] });

class Device {
  files = new Map<string, LocalFile>();
  kv = new Map<string, unknown>();
  mirror: Mirror;
  constructor(readonly name: string, adapter: StorageAdapter) {
    const store: FileStore = {
      all: async () => (await nap(1), [...this.files.values()]), get: async (p) => this.files.get(p), put: async (f) => void this.files.set(f.path, f),
      bulkPut: async (fs) => fs.forEach((f) => this.files.set(f.path, f)), remove: async (p) => void this.files.delete(p), subscribe: () => () => {},
      modifyAll: async (change) => { const r = change([...this.files.values()]); r.forget?.forEach((p) => this.files.delete(p)); r.put.forEach((f) => this.files.set(f.path, f)); },
      modify: async (p, change) => { const r = change(this.files.get(p)); if (r === null) this.files.delete(p); else if (r) this.files.set(p, r); },
    };
    const kv: KeyValue = { get: async <T,>(k: string) => this.kv.get(k) as T, set: async (k, v) => void this.kv.set(k, v), del: async (k) => void this.kv.delete(k) };
    this.mirror = new Mirror({ adapter, files: store, kv, useLongpoll: false, onDrop: async () => {} });
  }
  // What the app does when you save, delete or add a task.
  edit(path: string, change: (s: string) => string) {
    const f = this.files.get(path);
    if (!f || f.deleted) return false;
    this.files.set(path, { ...f, content: change(f.content), dirty: true, mtime: Date.now() });
    return true;
  }
  add(path: string, content: string) { this.files.set(path, { path, content, rev: null, dirty: true, deleted: false, mtime: Date.now() }); }
  del(path: string) { const f = this.files.get(path); if (f) f.rev ? this.files.set(path, { ...f, deleted: true, dirty: false, mtime: Date.now() }) : this.files.delete(path); }
  live() { return Object.fromEntries([...this.files.values()].filter((f) => !f.deleted).map((f) => [f.path, f.content]).sort()); }
}

describe.each(Object.entries(drives))('%s', (_name, make) => {
  const realFetch = globalThis.fetch;
  beforeEach(async () => {
    const m = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) });
    syncLog.clear();
    await setGithubToken('t'); setGithubRepo({ owner: 'me', name: 'tasks', branch: 'main' });
    rand = rng(1);
  });
  afterEach(() => { vi.unstubAllGlobals(); globalThis.fetch = realFetch; });

  it('an edit made while that task is uploading is kept', async () => {
    const drive = make(); const A = new Device('A', drive()); const B = new Device('B', drive());
    A.add('/Inbox/T.md', fresh('T'));
    await A.mirror.start(); await B.mirror.start();
    A.edit('/Inbox/T.md', (s) => `${s}first\n`);
    const running = A.mirror.sync();
    let k = 0;
    while (k < 12) { A.edit('/Inbox/T.md', (s) => `${s}typed ${k}\n`); k++; await nap(3); }
    await running; await A.mirror.sync(); await A.mirror.sync(); await B.mirror.sync();
    for (const d of [A, B]) for (const w of ['first', ...Array.from({ length: k }, (_, i) => `typed ${i}`)]) expect(d.files.get('/Inbox/T.md')!.content, `${d.name}: ${w}`).toContain(`${w}\n`);
  });

  it('an edit made while a newer copy is downloading is kept', async () => {
    const drive = make(); const A = new Device('A', drive()); const B = new Device('B', drive());
    for (const t of ['T', 'U', 'V']) A.add(`/Inbox/${t}.md`, fresh(t));
    await A.mirror.start(); await B.mirror.start();
    for (const t of ['T', 'U', 'V']) B.edit(`/Inbox/${t}.md`, (s) => `${s}from B\n`);
    await B.mirror.sync();
    const running = A.mirror.sync();
    for (let i = 0; i < 6; i++) { await nap(3); for (const t of ['T', 'U', 'V']) A.edit(`/Inbox/${t}.md`, (s) => `${s}A${i}\n`); }
    await running; await A.mirror.sync(); await A.mirror.sync(); await B.mirror.sync();
    for (const d of [A, B]) for (const t of ['T', 'U', 'V']) for (const w of ['from B', 'A0', 'A5']) expect(d.files.get(`/Inbox/${t}.md`)!.content, `${d.name} ${t}: ${w}`).toContain(`${w}\n`);
  });

  it('a task deleted while it is uploading stays deleted', async () => {
    const drive = make(); const A = new Device('A', drive()); const B = new Device('B', drive());
    A.add('/Inbox/T.md', fresh('T'));
    await A.mirror.start(); await B.mirror.start();
    A.edit('/Inbox/T.md', (s) => `${s}x\n`);
    const running = A.mirror.sync();
    await new Promise((r) => setTimeout(r, 5));
    A.del('/Inbox/T.md');
    await running; await A.mirror.sync(); await B.mirror.sync();
    expect(A.live()).toEqual({}); expect(B.live()).toEqual({});
  });

  it('edited here, deleted there: the edit wins and syncing carries on', async () => {
    const drive = make(); const A = new Device('A', drive()); const B = new Device('B', drive());
    A.add('/Inbox/T.md', fresh('T'));
    await A.mirror.start(); await B.mirror.start();
    A.del('/Inbox/T.md'); await A.mirror.sync();
    B.edit('/Inbox/T.md', (s) => `${s}still needed\n`); B.add('/Inbox/New.md', fresh('New'));
    await B.mirror.sync(); await A.mirror.sync();
    expect(syncLog.lastError()?.message ?? null).toBe(null);
    for (const d of [A, B]) { expect(d.live()['/Inbox/T.md'], d.name).toContain('still needed'); expect(d.live()['/Inbox/New.md'], d.name).toBeTruthy(); }
  });

  it('a task uploaded while another device saves, then deleted there, goes here too', async () => {
    const drive = make(); const A = new Device('A', drive()); const mine = drive(); const B = new Device('B', mine);
    A.add('/Inbox/T.md', fresh('T'));
    await A.mirror.start(); await B.mirror.start();
    const upload = mine.upload.bind(mine); let first = true;
    mine.upload = async (...a) => {
      if (first) { first = false; A.add('/Inbox/FromA.md', fresh('FromA')); await A.mirror.sync(); }
      return upload(...a);
    };
    B.add('/Inbox/X.md', fresh('X')); await B.mirror.sync(); // A saves in the middle of this
    await A.mirror.sync(); A.del('/Inbox/X.md'); await A.mirror.sync();
    await B.mirror.sync();
    for (const d of [A, B]) expect(Object.keys(d.live()), d.name).toEqual(['/Inbox/FromA.md', '/Inbox/T.md']);
  });

  it('the same when the upload is cut off half-way', async () => {
    const drive = make(); const A = new Device('A', drive()); const mine = drive(); const B = new Device('B', mine);
    A.add('/Inbox/T.md', fresh('T'));
    await A.mirror.start(); await B.mirror.start();
    const upload = mine.upload.bind(mine); let n = 0;
    mine.upload = async (...a) => { if (++n === 2) throw new Error('offline'); return upload(...a); };
    B.add('/Inbox/X.md', fresh('X')); B.add('/Inbox/Y.md', fresh('Y')); await B.mirror.sync();
    await A.mirror.sync(); A.del('/Inbox/X.md'); await A.mirror.sync();
    await B.mirror.sync(); await A.mirror.sync();
    for (const d of [A, B]) expect(Object.keys(d.live()), d.name).toEqual(['/Inbox/T.md', '/Inbox/Y.md']);
    B.mirror.stop();
  });

  it('the same when a download is cut off half-way', async () => {
    const drive = make(); const A = new Device('A', drive()); const mine = drive(); const B = new Device('B', mine);
    A.add('/Inbox/T.md', fresh('T'));
    await A.mirror.start(); await B.mirror.start();
    A.add('/Inbox/X.md', fresh('X')); A.add('/Inbox/Y.md', fresh('Y')); await A.mirror.sync();
    const download = mine.download.bind(mine); let n = 0;
    mine.download = async (p) => { if (++n === 2) throw new Error('offline'); return download(p); };
    await B.mirror.sync();
    for (const p of ['/Inbox/X.md', '/Inbox/Y.md']) A.del(p);
    await A.mirror.sync(); await B.mirror.sync();
    for (const d of [A, B]) expect(Object.keys(d.live()), d.name).toEqual(['/Inbox/T.md']);
    B.mirror.stop();
  });

  it('two devices bring the same deleted task back at once, then it is deleted again', async () => {
    const drive = make(); const mine = drive(); const [A, B, C] = [new Device('A', drive()), new Device('B', mine), new Device('C', drive())];
    A.add('/Inbox/T.md', fresh('T')); A.add('/Inbox/U.md', fresh('U'));
    for (const d of [A, B, C]) await d.mirror.start();
    A.del('/Inbox/T.md'); await A.mirror.sync();
    for (const d of [B, C]) d.edit('/Inbox/T.md', (s) => `${s}same edit\n`);
    const list = mine.list.bind(mine); let first = true;
    mine.list = async (c) => { const r = await list(c); if (first) { first = false; await C.mirror.sync(); } return r; };
    await B.mirror.sync(); await A.mirror.sync();
    A.del('/Inbox/T.md'); await A.mirror.sync();
    for (const d of [B, C]) await d.mirror.sync();
    for (const d of [A, B, C]) expect(Object.keys(d.live()), d.name).toEqual(['/Inbox/U.md']);
  });

  it.each(Array.from({ length: Number(process.env.SYNC_SEEDS ?? 6) }, (_, i) => i + 1))('three devices, 60 random changes, seed %i: all end up the same with nothing lost', async (seed) => {
    rand = rng(seed * 7919);
    const drive = make(); const ds = ['A', 'B', 'C'].map((n) => new Device(n, drive()));
    const written = new Map<string, Set<string>>(); // path → notes that must survive
    const gone = new Set<string>();
    ds[0].add('/Inbox/T0.md', fresh('T0'));
    await ds[0].mirror.start();
    await Promise.all(ds.slice(1).map((d) => d.mirror.start()));
    const running: Promise<void>[] = [];
    for (let i = 0; i < 60; i++) {
      const d = ds[Math.floor(rand() * 3)]; const r = rand();
      const paths = Object.keys(d.live()).filter((p) => !gone.has(p));
      const path = paths[Math.floor(rand() * paths.length)];
      if (r < 0.15) { const id = `${d.name}${i}`; d.add(`/Inbox/${id}.md`, fresh(id)); written.set(`/Inbox/${id}.md`, new Set()); }
      else if (r < 0.2 && path && path !== '/Inbox/T0.md') { d.del(path); gone.add(path); }
      else if (r < 0.65 && path) { const w = `note ${d.name}${i}`; if (d.edit(path, (s) => `${s}${w}\n`)) (written.get(path) ?? written.set(path, new Set()).get(path)!).add(w); }
      else running.push(d.mirror.sync());
      await nap(3);
    }
    await Promise.all(running);
    for (let i = 0; i < 4; i++) for (const d of ds) await d.mirror.sync();
    const [a, b, c] = ds.map((d) => d.live());
    expect(b).toEqual(a); expect(c).toEqual(a);
    const lost = [...written].filter(([p]) => !gone.has(p)).flatMap(([p, ws]) => (a[p] ? [...ws].filter((w) => !a[p].includes(`${w}\n`)).map((w) => `${p}: ${w}`) : [`${p} missing`]));
    expect(lost).toEqual([]);
  }, 30_000);
});

describe('trouble on the way', () => {
  beforeEach(() => { syncLog.clear(); rand = rng(3); });

  it('a shared backup file replaced by an older copy (OneDrive, Syncthing): new tasks go back in, deleted ones stay gone', async () => {
    let disk: string | null = null;
    const drive = () => new SingleFileSyncAdapter({ read: async () => disk, write: async (s) => void (disk = s) });
    const A = new Device('A', drive()); const B = new Device('B', drive());
    A.add('/Inbox/Old.md', fresh('Old')); A.add('/Inbox/Bin.md', fresh('Bin'));
    await A.mirror.start(); await B.mirror.start();
    const older = disk;
    A.add('/Inbox/New.md', fresh('New')); await A.mirror.sync();
    disk = older; // the other computer's copy lands on top
    await A.mirror.sync(); await A.mirror.sync(); await B.mirror.sync();
    for (const d of [A, B]) expect(Object.keys(d.live()), d.name).toEqual(['/Inbox/Bin.md', '/Inbox/New.md', '/Inbox/Old.md']);
    A.del('/Inbox/Bin.md'); await A.mirror.sync(); await B.mirror.sync();
    for (const d of [A, B]) expect(Object.keys(d.live()), d.name).toEqual(['/Inbox/New.md', '/Inbox/Old.md']);
  });

  it('the app closes after an upload arrives but before it hears back: later edits are kept', async () => {
    const c = { files: new Map(), log: [] as string[], n: 0 };
    const cut = new CloudAdapter(c); const upload = cut.upload.bind(cut); let die = true;
    cut.upload = async (p, s, r) => { const out = await upload(p, s, r); if (die) throw new Error('closed'); return out; };
    const A = new Device('A', cut);
    A.add('/Inbox/T.md', fresh('T'));
    await A.mirror.start();
    die = false;
    A.edit('/Inbox/T.md', (s) => `${s}after\n`);
    await A.mirror.sync();
    expect(A.live()['/Inbox/T.md']).toContain('after\n');
    expect(c.files.get('/inbox/t.md').content).toContain('after\n');
    A.mirror.stop();
  });
});
