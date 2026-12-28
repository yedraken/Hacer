// Long-term goals: the file format, numbers, and syncing, archiving and backing up between two devices.
import { describe, expect, it, vi } from 'vitest';
vi.mock('../src/app/cards', () => ({ cardStore: { add: async () => undefined, remove: async () => undefined } }));
import { DEFAULT_SETTINGS } from '../src/app/settings';
import { TaskService } from '../src/app/taskService';
import type { Capture, LocalDb, LocalFile } from '../src/storage/repo';
import { ConflictError, NotFoundError, type ListResult, type StorageAdapter } from '../src/storage/storageAdapter';
import { Mirror } from '../src/sync/mirror';
import { addEntry, addMilestone, buildBackup, buildTask, editMilestones, goalPace, goalPath, goalProgress, goalsFromFiles, goalSummary, goalTotal, isNoteFile, newGoal, parseAmount, parseBackup, parseGoal, removeEntry, serializeBackup, serializeGoal, setMilestone, withUnit, type Goal } from '../src/core';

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

const G = '/Projects/Guitar/_goal.md';
const T = new Date(2026, 11, 24, 21, 33, 5);
const goals = (a: ReturnType<typeof app>) => goalsFromFiles([...a.files.values()]);
const round = (g: Goal) => parseGoal(serializeGoal(g))!;

describe('goal file', () => {
  it('keeps everything, whatever is typed', () => {
    let g = newGoal({ why: 'To "play": for #friends — and \\ me', target: 1000.5, unit: '£', habit: 'guitar', started: '2026-12-24', extra: ['Something I wrote by hand.'] });
    for (const t of ['Play [x] song', '2026-01-01 deadline', '- dash', '+3 chords', '## Log', '🎸 日本']) g = addMilestone(g, t);
    for (const n of ['got the F chord', '+3 more', '✓ done', '· dot', '## Milestones', '- [ ] box', '-5', 'a: b', '---', 'status: done', '  two\nlines ']) g = addEntry(g, { note: n }, T);
    g = addEntry(g, { amount: -20.25, note: '+1' }, T);
    g = addEntry(g, { amount: 3 }, T);
    g = setMilestone(g, '+3 chords', true, T);
    const back = round(g);
    expect(back).toEqual(g);
    expect(serializeGoal(back)).toBe(serializeGoal(g));
    expect(new Set(g.log.map((e) => e.at)).size).toBe(g.log.length);
  });
  it('random goals survive saving and loading', () => {
    const bits = ['+', '-', '✓', '·', ' ', '1', '.5', '[x]', '#', 'a', '"', "'", ':', '2026-01-01', '\\', '🎒', '*', '(', '`', '$&'];
    let seed = 7;
    const r = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const word = () => Array.from({ length: 1 + r(6) }, () => bits[r(bits.length)]).join('');
    for (let i = 0; i < 3000; i++) {
      let g = newGoal({ why: word(), unit: word(), target: r(2) ? 1 + r(100) : null });
      for (let j = 0; j < 4; j++) {
        g = addMilestone(g, word());
        g = addEntry(g, { amount: r(3) ? (r(2000) - 1000) / 100 : null, note: r(3) ? word() : '' }, T);
      }
      if (g.milestones.length) g = setMilestone(g, g.milestones[r(g.milestones.length)].text, true, T);
      expect(round(g)).toEqual(g);
    }
  });
  it('reads hand-written and Windows files', () => {
    const g = parseGoal('---\r\nwhy: fun\r\ntarget: 20\r\nunit: books\r\n---\r\n* [X] First\r\n- 2026-12-01 bought a guitar\r\n- 2026-12-02 +2\r\nhello\r\n')!;
    expect(g).toMatchObject({ why: 'fun', target: 20, unit: 'books', extra: ['hello'], milestones: [{ text: 'First', done: true }] });
    expect(g.log.map((e) => [e.at, e.amount, e.note])).toEqual([['2026-12-01', null, 'bought a guitar'], ['2026-12-02', 2, '']]);
    expect(round(g)).toEqual(g);
    expect(parseGoal('')).toMatchObject({ target: null, log: [] });
    expect(parseGoal('---\ntarget: -4\n---\n')!.target).toBe(null);
  });
  it('milestones: tick, untick, reword, reorder, remove', () => {
    let g = ['A', 'B', 'C'].reduce(addMilestone, newGoal());
    g = setMilestone(g, 'B', true, T);
    expect(addMilestone(g, 'b')).toBe(g);
    expect(setMilestone(g, 'B', true, T)).toBe(g);
    const e = editMilestones(g, ['C', 'B side', 'A', 'a', '']);
    expect(e.milestones).toEqual([{ text: 'C', done: false }, { text: 'B side', done: true }, { text: 'A', done: false }]);
    expect(e.log).toMatchObject([{ milestone: 'B side' }]);
    expect(round(e)).toEqual(e);
    expect(editMilestones(g, ['A', 'C'])).toMatchObject({ log: [], milestones: [{ text: 'A' }, { text: 'C' }] });
    expect(setMilestone(e, 'B side', false).log).toEqual([]);
  });
});

describe('goal numbers', () => {
  it('understands amounts', () => {
    const ok: [string, number][] = [['3', 3], ['+3', 3], ['-20', -20], ['−20', -20], ['£1,250.50', 1250.5], ['1,000', 1000], ['2,5', 2.5], ['12.', 12], ['.5', 0.5], ['1 000', 1000], ['0', 0]];
    for (const [s, n] of ok) expect(parseAmount(s), s).toBe(n);
    for (const s of ['', 'abc', '1e9', '3 books', '--3', '1.2.3', '99999999999', 'Infinity', '-']) expect(parseAmount(s), s).toBe(null);
  });
  it('adds up without rounding dust, and says so plainly', () => {
    let g = newGoal({ target: 1000, unit: '£' });
    for (let i = 0; i < 10; i++) g = addEntry(g, { amount: 0.1 }, T);
    expect(goalTotal(g)).toBe(1);
    expect(goalSummary(g)).toBe('£1 of £1,000');
    expect(withUnit(1250.5, '£')).toBe('£1,250.50');
    expect(withUnit(-20, '£')).toBe('−£20');
    expect(goalSummary(addEntry(newGoal({ target: 20, unit: 'books' }), { amount: 7 }, T))).toBe('7 of 20 books');
    expect(goalProgress(addEntry(newGoal({ target: 5 }), { amount: 9 }, T))).toBe(1);
    expect(goalProgress(addEntry(newGoal({ target: 5 }), { amount: -9 }, T))).toBe(0);
    expect(goalProgress(newGoal())).toBe(null);
  });
  it('works out the pace', () => {
    const g = addEntry(newGoal({ target: 20, unit: 'books' }), { amount: 7 }, T);
    expect(goalPace(g, null, T)).toBe('13 books to go');
    expect(goalPace(g, '2026-12-28', T)).toBe('13 books to go by 28 Dec');
    expect(goalPace(g, '2026-12-24', T)).toBe('13 books to go by 24 Dec');
    expect(goalPace(g, '2027-12-24', T)).toBe('13 books to go · about 1.1 a month to make it by 24 Dec 2027');
    expect(goalPace(g, '2036-12-24', T)).toBe('13 books to go by 24 Dec 2036');
    expect(goalPace(g, '2026-12-01', T)).toContain('has passed');
    expect(goalPace(addEntry(g, { amount: 13 }, T), '2026-12-01', T)).toBe('You made it 🎉');
    expect(goalPace(newGoal(), '2027-01-01', T)).toBe(null);
  });
});

describe('goals in the app', () => {
  const start = async (a: ReturnType<typeof app>, o: Partial<Goal> = {}) => a.svc.createGoal('Guitar', newGoal(o), null);
  const two = async () => {
    const cloud = makeCloud(); const x = app(cloud); const y = app(cloud);
    const both = async () => { for (let i = 0; i < 2; i++) { await x.mirror.sync(); await y.mirror.sync(); } };
    await x.mirror.start(); await y.mirror.start();
    return { x, y, both };
  };

  it('is not a task or a note, and never replaces a goal or a task', async () => {
    const a = app(makeCloud());
    expect(await start(a)).toBe('Guitar');
    expect(await a.svc.allTasks()).toEqual([]);
    expect(isNoteFile(G, a.files.get(G)!.content)).toBe(false);
    expect(await a.svc.createGoal('guitar', newGoal(), null)).toBe(null);
    for (const bad of ['', '  ', 'Inbox', 'Templates', '_Trash', '///', '...']) expect(await a.svc.createGoal(bad, newGoal(), null), bad).toBe(null);
    await a.svc.createProject('Reading');
    expect(await a.svc.createGoal('READING', newGoal({ target: 20 }), '2027-12-31')).toBe('Reading');
    expect((await a.svc.projectMeta('Reading')).goal_date).toBe('2027-12-31');
    expect(await a.svc.createGoal('Gym/swim', newGoal(), null)).toBe('Gym swim');
    expect(await a.svc.createGoal('🎸', newGoal(), null)).toBe('🎸');
    const built = buildTask('x', { estimated_minutes: 5, category: 'Home', urgency_score: 1, tags: [] }, { project: 'Odd', taken: new Set(), source: 'typed' })!;
    await a.svc.writeRaw(goalPath('Odd'), built.content);
    expect(await a.svc.changeGoal('Odd', (g) => addEntry(g, { note: 'x' }))).toBe(null);
    expect(a.files.get(goalPath('Odd'))!.content).toBe(built.content);
  });

  it('quick taps all count', async () => {
    const a = app(makeCloud());
    await start(a, { target: 50 });
    await Promise.all(Array.from({ length: 25 }, () => a.svc.changeGoal('Guitar', (g) => addEntry(g, { amount: 1 }))));
    expect(goalTotal(goals(a).Guitar)).toBe(25);
  });

  it('logging on two devices at once adds up; both ticking a milestone counts once', async () => {
    const { x, y, both } = await two();
    await start(x, { target: 20, milestones: [{ text: 'One song', done: false }] });
    await both();
    await x.svc.changeGoal('Guitar', (g) => setMilestone(addEntry(g, { amount: 2, note: 'x' }, T), 'One song', true, T));
    const later = new Date(T.getTime() + 86_400_000);
    await y.svc.changeGoal('Guitar', (g) => setMilestone(addEntry(addEntry(g, { amount: 3 }, later), { note: 'y' }, later), 'One song', true, later));
    await y.svc.changeGoal('Guitar', (g) => ({ ...g, why: 'fun' }));
    await both();
    for (const d of [x, y]) {
      const g = goals(d).Guitar;
      expect(goalTotal(g)).toBe(5);
      expect(g.why).toBe('fun');
      expect(g.milestones).toEqual([{ text: 'One song', done: true }]);
      expect(g.log.filter((e) => e.milestone)).toHaveLength(1);
    }
    await x.svc.changeGoal('Guitar', (g) => removeEntry(g, g.log.find((e) => e.amount === 3)!));
    await both();
    expect(goalTotal(goals(y).Guitar)).toBe(2);
  });

  it('the same goal started on both devices becomes one', async () => {
    const { x, y, both } = await two();
    await start(x); await x.svc.changeGoal('Guitar', (g) => addMilestone(addEntry(g, { note: 'from x' }, T), 'mx'));
    await start(y); await y.svc.changeGoal('Guitar', (g) => addMilestone(addEntry(g, { note: 'from y' }, T), 'my'));
    await both();
    for (const d of [x, y]) {
      expect(Object.keys(goals(d))).toEqual(['Guitar']);
      expect(goals(d).Guitar.log.map((e) => e.note).sort()).toEqual(['from x', 'from y']);
      expect(goals(d).Guitar.milestones.map((m) => m.text).sort()).toEqual(['mx', 'my']);
      expect([...d.files.keys()].filter((p) => /_goal.*\.md$/.test(p) && !d.files.get(p)!.deleted)).toEqual([G]);
    }
  });

  it('an upload whose answer got lost is not taken for someone else’s goal', async () => {
    const cloud = makeCloud(); const upload = cloud.upload.bind(cloud); let fail = true;
    cloud.upload = async (p, c, r) => { const res = await upload(p, c, r); if (fail && p.endsWith('_goal.md')) { fail = false; throw new Error('network'); } return res; };
    const x = app(cloud); await x.mirror.start();
    await start(x); await x.svc.changeGoal('Guitar', (g) => addEntry(g, { note: 'typo' }, T));
    await x.mirror.sync().catch(() => undefined);
    expect(fail).toBe(false);
    await x.svc.changeGoal('Guitar', (g) => removeEntry(g, g.log[0]));
    await x.mirror.sync(); await x.mirror.sync();
    expect(goals(x).Guitar.log).toEqual([]);
  });

  it('a setting filled in on one device beats an empty one on the other', async () => {
    const { x, y, both } = await two();
    await start(x, { why: 'fun', target: 20, unit: 'songs' }); await start(y, { habit: 'practise' });
    await both();
    for (const d of [x, y]) expect(goals(d).Guitar).toMatchObject({ why: 'fun', target: 20, unit: 'songs', habit: 'practise' });
    await x.svc.changeGoal('Guitar', (g) => ({ ...g, target: null, unit: '', why: '' })); await both();
    expect(goals(y).Guitar).toMatchObject({ why: '', target: null, unit: '' });
  });

  it('removing keeps the project; undo, archive and backup keep the goal', async () => {
    const { x, y, both } = await two();
    await start(x, { target: 5 }); await x.svc.changeGoal('Guitar', (g) => addEntry(g, { amount: 2 }, T)); await both();
    const raw = x.files.get(G)!.content;
    await x.svc.removeGoal('Guitar'); await both();
    expect(goals(y)).toEqual({});
    expect(y.files.has('/Projects/Guitar/_project.yaml')).toBe(true);
    await x.svc.writeRaw(G, raw); await both();
    expect(goalTotal(goals(y).Guitar)).toBe(2);
    const back = parseBackup(serializeBackup(buildBackup([...x.files.values()].filter((f) => !f.deleted))));
    expect(goalsFromFiles(Object.values(back.files))).toEqual(goals(x));
    await x.svc.archiveProject('Guitar'); await both();
    expect(goals(y)).toEqual({});
    await y.svc.restoreArchived('/_Archive/Guitar/_goal.md');
    expect(goalTotal(goals(y).Guitar)).toBe(2);
  });
});
