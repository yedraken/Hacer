// Where features meet: backups into newer data, project names, undo, archives, encryption renames, search.
import { describe, expect, it, vi } from 'vitest';
vi.mock('../src/app/cards', () => ({ cardStore: { add: async () => undefined, remove: async () => undefined } }));
import { DEFAULT_SETTINGS } from '../src/app/settings';
import { TaskService } from '../src/app/taskService';
import type { Capture, LocalDb, LocalFile } from '../src/storage/repo';
import { ConflictError, NotFoundError, type ListResult, type StorageAdapter } from '../src/storage/storageAdapter';
import { Mirror } from '../src/sync/mirror';
import { addEntry, addMilestone, buildBackup, buildIndex, goalsFromFiles, matchProject, merge3, newGoal, projectToken, projectsOf, quickFind, serializeBackup, unzip, zip, type BackupInput } from '../src/core';
import { undoHistory } from '../src/app/undoHistory';
import { applyRestore, previewRestore } from '../src/storage/restore';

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
  return { svc, files, store: db.files, mirror: new Mirror({ adapter: cloud, files: db.files, kv: db.kv, useLongpoll: false, onDrop: async () => {} }) };
}

const T = new Date(2026, 11, 24, 21, 33, 5);
type App = ReturnType<typeof app>;
const goals = (a: App) => goalsFromFiles([...a.files.values()]);
const live = (a: App) => [...a.files.values()].filter((f) => !f.deleted).map((f) => f.path).sort();
const merge = async (a: App, backup: BackupInput) => (await applyRestore((await previewRestore(backup, a.store, 'merge')).items, a.store, 'merge')).stats;
const capture = async (a: App, text: string) => (await (await a.svc.capture(text, 'typed', { snackbar: false }))!.done)!;

describe('a backup merged into newer data', () => {
  for (const kind of ['json', 'zip'] as const)
    it(`never takes back what you did since (${kind})`, async () => {
      const a = app(makeCloud());
      await a.mirror.start();
      await a.svc.createGoal('Guitar', newGoal({ why: 'old' }), null);
      await a.svc.changeGoal('Guitar', (g) => addEntry(g, { note: 'monday' }, T));
      const t = await capture(a, 'write report');
      await a.svc.update(t.path, { subtasks: [{ text: 'a', done: false }] });
      await a.svc.saveTaskTemplate('Packing', ['Passport']);
      await a.mirror.sync();
      const files = [...a.files.values()].map((f) => ({ ...f, mtime: f.mtime - 3_600_000 }));
      const backup = kind === 'json' ? { name: 'x.hacer.json', text: serializeBackup(buildBackup(files)) } : { name: 'x.zip', bytes: zip(files.map((f) => ({ name: f.path, content: f.content, mtime: f.mtime }))) };
      await a.svc.changeGoal('Guitar', (g) => ({ ...addEntry(g, { note: 'tuesday' }), why: 'new' }));
      await a.svc.update(t.path, { subtasks: [{ text: 'a', done: true }, { text: 'b', done: false }], due_date: '2027-01-01' });
      await a.svc.saveTaskTemplate('Packing', ['Passport', 'Socks'], '/Templates/Workflows/Packing.md');
      const gone = await capture(a, 'call the bank');
      await a.mirror.sync();
      const before = new Map([...a.files].map(([k, f]) => [k, f.content]));
      a.files.delete(gone.path);
      const stats = await merge(a, backup);
      expect(stats.kept).toBeGreaterThanOrEqual(3);
      for (const p of ['/Projects/Guitar/_goal.md', t.path, '/Templates/Workflows/Packing.md']) expect(a.files.get(p)!.content, p).toBe(before.get(p));
    });
  it('still brings in newer edits, and files you don’t have', async () => {
    const a = app(makeCloud());
    await a.mirror.start();
    await a.svc.createGoal('Guitar', newGoal(), null);
    await a.mirror.sync();
    const b = app(makeCloud());
    for (const f of a.files.values()) b.files.set(f.path, { ...f });
    await b.svc.changeGoal('Guitar', (g) => addEntry(g, { note: 'on the phone' }));
    await b.svc.createProject('New one');
    const later = [...b.files.values()].map((f) => ({ ...f, mtime: Date.now() + 5000 }));
    await merge(a, { name: 'x.hacer.json', text: serializeBackup(buildBackup(later)) });
    expect(goals(a).Guitar.log.map((e) => e.note)).toEqual(['on the phone']);
    expect(live(a)).toContain('/Projects/New one/_project.yaml');
  });
  it('zip files keep their times', async () => {
    const at = new Date(2026, 11, 24, 21, 33, 6).getTime();
    expect(await unzip(zip([{ name: '/a.md', content: 'x', mtime: at }, { name: '/b.md', content: 'y' }]))).toEqual([{ name: '/a.md', content: 'x', mtime: at }, { name: '/b.md', content: 'y' }]);
  });
  it('one step ticked in one copy stays one step', () => {
    const f = (l: string) => `---\nid: x\nstatus: todo\n---\n${l}\n- [ ] b\n`;
    for (const [o, t] of [['- [x] a', '- [ ] a'], ['- [ ] a', '- [x] a']]) expect(merge3(null, f(o), f(t))).toBe(f('- [x] a'));
  });
});

describe('project names', () => {
  it('a typed +name finds the project you have', () => {
    const have = ['Work', 'Work/Clients', 'Learn guitar', 'Mum’s list', 'Read 20 books'];
    const ok: [string, string][] = [['work', 'Work'], ['Learn-guitar', 'Learn guitar'], ['learn_GUITAR', 'Learn guitar'], ['work/clients', 'Work/Clients'], ['work/new', 'Work/new'], ['Mum-s-list', 'Mum’s list'], ['Read-20-books', 'Read 20 books'], ['Garden', 'Garden'], ['clients', 'clients'], ['guitar', 'guitar']];
    for (const [typed, want] of ok) expect(matchProject(typed, have), typed).toBe(want);
    expect(matchProject('work', ['Work', 'work'])).toBe('work');
    for (const p of have) expect(matchProject(projectToken(p)!, have)).toBe(p);
    expect(projectToken('5k run')).toBe(null);
    expect(projectToken('🎸')).toBe(null);
  });
  it('captures go there, not into a second project', async () => {
    const a = app(makeCloud());
    await a.svc.createGoal('Learn guitar', newGoal(), null);
    for (const x of ['buy strings +Learn-guitar', 'tune it +learn-guitar']) expect((await capture(a, x)).project).toBe('Learn guitar');
    await a.svc.createProject('Work');
    expect((await capture(a, 'plan +work')).path).toBe('/Projects/Work/Plan.md');
    expect(await a.svc.createProject('WORK')).toBe('Work');
    expect((await capture(a, 'dig +Garden')).project).toBe('Garden');
    expect(await a.svc.createGoal('Learn-guitar', newGoal(), null)).toBe(null);
  });
  it('“Events 2027” is a project like any other; “Events” is Hacer’s own', async () => {
    expect(projectsOf([], ['Events 2027', 'Journals of mine', 'Templates for work', 'Events', 'Projects/Garden', '_Trash', 'Incubator/x'])).toEqual(['Inbox', 'Events 2027', 'Garden', 'Journals of mine', 'Templates for work']);
    const a = app(makeCloud());
    for (const n of ['Events', 'journals', 'Drop_folder']) expect(await a.svc.createGoal(n, newGoal(), null), n).toBe(null);
  });
});

describe('undo, archive, encryption, search', () => {
  it('undoing an older goal change keeps what came after', async () => {
    const a = app(makeCloud());
    await a.svc.createGoal('Guitar', newGoal(), null);
    for (const n of ['one', 'two', 'three']) {
      undoHistory.cut();
      await a.svc.changeGoal('Guitar', (g) => addEntry(g, { note: n }));
    }
    const r = await a.svc.undoAction(undoHistory.entries()[1].id);
    expect(r).toEqual({ ok: true, changedSince: 0 });
    expect(goals(a).Guitar.log.map((e) => e.note)).toEqual(['one', 'three']);
  });
  it('archiving a second project with the same name keeps them apart', async () => {
    const a = app(makeCloud());
    for (const why of ['first', 'second']) {
      await a.svc.createGoal('Guitar', newGoal({ why }), null);
      await a.svc.archiveProject('Guitar');
    }
    expect(live(a)).toEqual(['/_Archive/Guitar (2)/_goal.md', '/_Archive/Guitar (2)/_project.yaml', '/_Archive/Guitar/_goal.md', '/_Archive/Guitar/_project.yaml']);
  });
  it('turning encryption off never puts a task over a note or a goal', async () => {
    const a = app(makeCloud());
    await a.svc.createGoal('Trip', newGoal({ why: 'sun' }), null);
    await a.svc.writeRaw('/Projects/Trip/Plan.md', '# Plan\nmy note');
    await capture(a, 'Plan +Trip'); await capture(a, '_goal +Trip');
    await a.svc.renameAll(true); await a.svc.renameAll(false);
    expect(a.files.get('/Projects/Trip/Plan.md')!.content).toBe('# Plan\nmy note');
    expect(goals(a).Trip.why).toBe('sun');
    expect((await a.svc.allTasks()).map((t) => t.title).sort()).toEqual(['Plan', '_goal']);
  });
  it('search finds a goal with no tasks, by name or by its log', () => {
    const g = addMilestone(addEntry(newGoal({ why: 'fun' }), { note: 'Got the F chord' }, T), 'Busk once');
    const ix = buildIndex([], [], [{ name: 'Chord book' }, { name: 'Learn guitar', text: [g.why, 'Busk once', 'Got the F chord'].join('\n') }]);
    expect(quickFind(ix, 'guit').projects.map((p) => p.name)).toEqual(['Learn guitar']);
    expect(quickFind(ix, 'chord').projects.map((p) => p.name)).toEqual(['Chord book', 'Learn guitar']);
    expect(quickFind(ix, 'busk').projects.map((p) => p.name)).toEqual(['Learn guitar']);
  });
});
