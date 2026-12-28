// One check for each finding in the release review (28 December 2026), so none of them comes back.
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeBackup, backupProblem, isComplete } from '../src/app/backup';
import { DEFAULT_SETTINGS, keptOnReset, settings } from '../src/app/settings';
import { DEVICE_SECRETS } from '../src/adapters/secrets';
import { BackupError, buildBackup, buildBackupZip, contentRev, LAZY_STUB_PREFIX, parseBackup, parseTaskFile, serializeBackup, serializeTask, unzip, zip, type BackupInput, type Task } from '../src/core';
import { SingleFileSyncAdapter } from '../src/storage/fileSync';
import { createLocalDb, copyLegacyDb } from '../src/storage/repo.dexie';
import type { LocalDb, LocalFile } from '../src/storage/repo';
import { applyRestore, isDestructive, planRestore, previewRestore, RestoreChangedError, RestoreNotConfirmedError, takeBackupVersion } from '../src/storage/restore';
import { ConflictError, NotFoundError, type ListResult, type StorageAdapter } from '../src/storage/storageAdapter';
import { Mirror } from '../src/sync/mirror';

let n = 0;
/** A device with a real (in-memory) IndexedDB behind it. */
function device(adapter: StorageAdapter) {
  const db = createLocalDb(`dev-${++n}`);
  const mirror = new Mirror({ adapter, files: db.files, kv: db.kv, useLongpoll: false, onDrop: async () => {} });
  const live = async () => Object.fromEntries((await db.files.all()).filter((f) => !f.deleted).map((f) => [f.path, f.content]));
  const edit = async (path: string, change: Partial<Task>) => {
    const f = (await db.files.get(path))!;
    await db.files.put({ ...f, content: serializeTask({ ...parseTaskFile(path, f.content, () => 'x'), ...change }), dirty: true, mtime: Date.now() });
  };
  const read = async (path: string) => parseTaskFile(path, (await db.files.get(path))!.content, () => 'x');
  const add = (path: string, content: string) => db.files.put({ path, content, rev: null, dirty: true, deleted: false, mtime: Date.now() });
  return { db, mirror, live, edit, read, add };
}
type Dev = ReturnType<typeof device>;
const task = (title: string, o: Partial<Task> = {}) => serializeTask({ ...parseTaskFile(`/Inbox/${title}.md`, '', () => `id-${title}`), title, notes: '', subtasks: [], ...o });

function sharedFile() {
  const f = { disk: null as string | null };
  return { f, drive: () => new SingleFileSyncAdapter({ read: async () => f.disk, write: async (s) => void (f.disk = s) }) };
}
function cloud() {
  const files = new Map<string, { path: string; content: string; rev: string }>();
  const log: string[] = [];
  let k = 0;
  const c = { files, online: true };
  const up = () => { if (!c.online) throw new Error('offline'); };
  const make = (): StorageAdapter => ({
    name: 'cloud', isConnected: async () => true, disconnect: async () => {}, createFolder: async () => {}, waitForChanges: async () => ({ changes: false }),
    async list(cursor) {
      up();
      const r: ListResult = { files: [], deleted: [], folders: [], cursor: String(log.length), reset: !cursor };
      for (const p of cursor ? new Set(log.slice(+cursor)) : files.keys()) { const f = files.get(p); if (f) r.files.push({ path: f.path, rev: f.rev, serverModified: Date.now() }); else r.deleted.push(p); }
      return r;
    },
    async download(p) { up(); const f = files.get(p.toLowerCase()); if (!f) throw new NotFoundError(p); return { ...f }; },
    async upload(p, content, rev) { up(); const key = p.toLowerCase(); const f = files.get(key); if (rev === null ? f : f?.rev !== rev) throw new ConflictError(p); files.set(key, { path: p, content, rev: String(++k) }); log.push(key); return { rev: String(k) }; },
    async remove(p, rev) { up(); const key = p.toLowerCase(); const f = files.get(key); if (!f) throw new NotFoundError(p); if (rev && f.rev !== rev) throw new ConflictError(p); files.delete(key); log.push(key); },
  });
  return Object.assign(c, { make });
}

const DAY = 86_400_000;
const NOW = new Date('2026-12-28T12:00').getTime();
beforeEach(() => vi.useFakeTimers({ now: NOW, toFake: ['Date'] }));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const snapshot = async (d: Dev, kind: 'json' | 'zip'): Promise<BackupInput> => {
  const b = await makeBackup(kind, null, { files: d.db.files });
  return { name: b.name, bytes: b.data };
};
/** A backup as versions before this one wrote it: no record of what each copy was made from. */
const oldSnapshot = async (d: Dev, kind: 'json' | 'zip'): Promise<BackupInput> => {
  const files = (await d.db.files.all()).map(({ path, content, mtime, rev }) => ({ path, content, mtime, rev }));
  return kind === 'json' ? { name: 'old.hacer.json', text: serializeBackup(buildBackup(files)) } : { name: 'old.zip', bytes: zip(files.map((f) => ({ name: f.path, content: f.content, mtime: f.mtime }))) };
};
const merge = async (d: Dev, b: BackupInput) => applyRestore((await previewRestore(b, d.db.files, 'merge')).items, d.db.files, 'merge');

describe('1. Replace checks the file, asks, and is all or nothing', () => {
  const setup = async () => {
    const s = sharedFile();
    const d = device(s.drive());
    await d.add('/Inbox/A.md', task('A'));
    await d.add('/Inbox/B.md', task('B'));
    await d.mirror.start();
    return { ...s, d };
  };
  const whole = zip([{ name: '/Inbox/A.md', content: task('A') }, { name: '/Inbox/B.md', content: task('B') }]);
  const flipped = whole.slice();
  flipped[60] ^= 0xff;
  const listed = buildBackupZip([{ path: '/Inbox/A.md', content: task('A') }, { path: '/Inbox/B.md', content: task('B') }]);
  const bad: Record<string, BackupInput | Promise<BackupInput>> = {
    'a zero-byte .hacer.json': { name: 'x.hacer.json', bytes: new Uint8Array() },
    'a zero-byte .zip': { name: 'x.zip', bytes: new Uint8Array() },
    'only spaces': { name: 'x.hacer.json', text: ' \n ' },
    'an unrelated zip': { name: 'x.zip', bytes: zip([{ name: 'readme.txt', content: 'hello' }]) },
    'Markdown that isn’t Hacer’s': { name: 'x.zip', bytes: zip([{ name: 'docs/README.md', content: '# Hello' }]) },
    'an empty zip': { name: 'x.zip', bytes: zip([]) },
    'a cut-off zip': { name: 'x.zip', bytes: whole.slice(0, whole.length - 60) },
    'a damaged zip': { name: 'x.zip', bytes: flipped },
    'a cut-off JSON': { name: 'x.hacer.json', text: serializeBackup(buildBackup([{ path: '/Inbox/A.md', content: task('A') }])).slice(0, 200) },
    'an entry with no contents': { name: 'x.hacer.json', text: JSON.stringify({ format: 'hacer-backup', version: 1, files: { '/inbox/a.md': { path: '/Inbox/A.md', content: task('A') }, '/inbox/b.md': { path: '/Inbox/B.md' } } }) },
    'a backup with nothing in it': { name: 'x.hacer.json', text: serializeBackup(buildBackup([])) },
    'other JSON': { name: 'x.json', text: '{"a":1}' },
    'an export with a file taken out': unzip(listed).then((fs) => ({ name: 'x.zip', bytes: zip(fs.filter((f) => !f.name.endsWith('B.md'))) })),
  };
  for (const [what, input] of Object.entries(bad))
    it(`refuses ${what}, and leaves both stores as they were`, async () => {
      const { d, f } = await setup();
      const before = [await d.db.files.all(), f.disk];
      for (const mode of ['replace', 'merge'] as const) await expect(previewRestore(await input, d.db.files, mode)).rejects.toThrow(BackupError);
      expect([await d.db.files.all(), f.disk]).toEqual(before);
      await d.mirror.sync();
      expect(Object.keys(parseBackup(f.disk!).files)).toHaveLength(2);
    });

  it('says what would go, and does nothing without a yes', async () => {
    const { d, f } = await setup();
    const input = { name: 'x.zip', bytes: zip([{ name: '/Inbox/A.md', content: task('A', { urgency_score: 5 }) }, { name: '/Inbox/C.md', content: task('C') }]) };
    const { items, plan } = await previewRestore(input, d.db.files, 'replace');
    expect(plan).toMatchObject({ removes: ['/Inbox/B.md'], overwrites: ['/Inbox/A.md'], stats: { added: 1, updated: 1, removed: 1 } });
    expect(isDestructive(plan)).toBe(true);
    const before = [await d.db.files.all(), f.disk];
    await expect(applyRestore(items, d.db.files, 'replace')).rejects.toThrow(RestoreNotConfirmedError);
    expect([await d.db.files.all(), f.disk]).toEqual(before);
    await applyRestore(items, d.db.files, 'replace', plan);
    await d.mirror.sync();
    expect(Object.keys(parseBackup(f.disk!).files).sort()).toEqual(['/inbox/a.md', '/inbox/c.md']);
  });

  it('asks again if a file it would delete has changed meanwhile', async () => {
    const { d } = await setup();
    const { items, plan } = await previewRestore({ name: 'x.zip', bytes: zip([{ name: '/Inbox/A.md', content: task('A') }]) }, d.db.files, 'replace');
    await d.edit('/Inbox/B.md', { notes: 'important' });
    const before = await d.live();
    await expect(applyRestore(items, d.db.files, 'replace', plan)).rejects.toThrow(RestoreChangedError);
    expect(await d.live()).toEqual(before);
  });

  it('a write that fails half-way changes nothing', async () => {
    const { d } = await setup();
    const { items, plan } = await previewRestore({ name: 'x.zip', bytes: zip([{ name: '/Inbox/C.md', content: task('C') }]) }, d.db.files, 'replace');
    const before = await d.db.files.all();
    const store = { ...d.db.files, modifyAll: (change: Parameters<typeof d.db.files.modifyAll>[0]) => d.db.files.modifyAll((now) => { const r = change(now); return { ...r, put: [...r.put, { path: { not: 'a key' } } as unknown as LocalFile] }; }) };
    await expect(applyRestore(items, store, 'replace', plan)).rejects.toThrow();
    expect(await d.db.files.all()).toEqual(before);
  });

  it('a new sync file still starts empty, and an emptied one is filled again', async () => {
    const { d, f } = await setup();
    f.disk = '';
    await d.mirror.sync();
    await d.mirror.sync();
    expect(Object.keys(await d.live())).toHaveLength(2);
    expect(Object.keys(parseBackup(f.disk!).files)).toHaveLength(2);
  });
});

describe('2. Smart merge never undoes what you did since the backup', () => {
  for (const kind of ['json', 'zip'] as const)
    for (const [age, snap] of [['new', snapshot], ['old-format', oldSnapshot]] as const)
      for (const edited of [true, false])
        it(`${age} ${kind}, ${edited ? 'edited since the last sync' : 'nothing waiting to sync'}`, async () => {
          const d = device(cloud().make());
          await d.add('/Inbox/T.md', task('T', { urgency_score: 1, notes: 'start' }));
          await d.mirror.start();
          vi.setSystemTime(NOW + 1000);
          const yesterday = await snap(d, kind);
          vi.setSystemTime(NOW + DAY);
          await d.edit('/Inbox/T.md', { status: 'done', completed_at: '2026-12-29T12:00:00', urgency_score: 5 });
          await d.mirror.sync();
          vi.setSystemTime(NOW + DAY + 60_000);
          if (edited) await d.edit('/Inbox/T.md', { notes: 'start\nmy note' });
          const before = await d.live();
          await merge(d, yesterday);
          expect(await d.live()).toEqual(before);
          expect(await d.read('/Inbox/T.md')).toMatchObject({ status: 'done', completed_at: '2026-12-29T12:00:00', urgency_score: 5 });
        });

  /** Laptop finishes the task and syncs; the phone, offline since yesterday, writes a note on its old copy. */
  const stalePhone = async () => {
    const c = cloud();
    const [laptop, phone] = [device(c.make()), device(c.make())];
    await laptop.add('/Inbox/T.md', task('T', { notes: 'start', urgency_score: 1 }));
    await laptop.mirror.start();
    await phone.mirror.start();
    vi.setSystemTime(NOW + DAY);
    await laptop.edit('/Inbox/T.md', { status: 'done', urgency_score: 5 });
    await laptop.mirror.sync();
    vi.setSystemTime(NOW + DAY + 3_600_000);
    await phone.edit('/Inbox/T.md', { notes: 'start\nfrom the phone' });
    return { laptop, phone };
  };
  for (const kind of ['json', 'zip'] as const) {
    it(`a phone that was behind: its note comes in, the task stays done (${kind})`, async () => {
      const { laptop, phone } = await stalePhone();
      const { stats, conflicts } = await merge(laptop, await snapshot(phone, kind));
      expect(stats.merged).toBe(1);
      expect(conflicts).toEqual([]);
      const t = await laptop.read('/Inbox/T.md');
      expect(t).toMatchObject({ status: 'done', urgency_score: 5 });
      expect(t.notes).toContain('from the phone');
    });
    it(`the same from an old-format backup: can’t tell, so yours stays and the other is offered (${kind})`, async () => {
      const { laptop, phone } = await stalePhone();
      const before = await laptop.live();
      const { conflicts } = await merge(laptop, await oldSnapshot(phone, kind));
      expect(await laptop.live()).toEqual(before);
      expect(conflicts.map((x) => x.path)).toEqual(['/Inbox/T.md']);
      expect(await takeBackupVersion(conflicts[0], laptop.db.files)).toBe(before['/Inbox/T.md']);
      expect((await laptop.read('/Inbox/T.md')).notes).toContain('from the phone');
    });
    it(`a phone that’s ahead: its changes come in beside yours (${kind})`, async () => {
      const c = cloud();
      const [laptop, phone] = [device(c.make()), device(c.make())];
      await laptop.add('/Inbox/T.md', task('T', { notes: 'start', urgency_score: 1 }));
      await laptop.mirror.start();
      await phone.mirror.start();
      vi.setSystemTime(NOW + DAY);
      await phone.edit('/Inbox/T.md', { status: 'done' });
      await phone.mirror.sync();
      await phone.edit('/Inbox/T.md', { due_date: '2027-01-02' });
      await laptop.edit('/Inbox/T.md', { urgency_score: 4 });
      await merge(laptop, await snapshot(phone, kind));
      expect(await laptop.read('/Inbox/T.md')).toMatchObject({ status: 'done', due_date: '2027-01-02', urgency_score: 4 });
    });
  }

  it('no cloud at all: two devices passing backups back and forth keep both sides', async () => {
    const [a, b] = [device(cloud().make()), device(cloud().make())];
    await a.add('/Inbox/T.md', task('T', { notes: 'start', urgency_score: 1 }));
    vi.setSystemTime(NOW + 1000);
    await merge(b, await snapshot(a, 'json'));
    vi.setSystemTime(NOW + DAY);
    await b.edit('/Inbox/T.md', { status: 'done' });
    await a.edit('/Inbox/T.md', { urgency_score: 5 });
    vi.setSystemTime(NOW + DAY + 1000);
    await merge(a, await snapshot(b, 'json'));
    expect(await a.read('/Inbox/T.md')).toMatchObject({ status: 'done', urgency_score: 5 });
    vi.setSystemTime(NOW + 2 * DAY);
    await a.edit('/Inbox/T.md', { due_date: '2027-01-02' });
    await merge(b, await snapshot(a, 'json'));
    expect(await b.read('/Inbox/T.md')).toMatchObject({ status: 'done', urgency_score: 5, due_date: '2027-01-02' });
  });

  it('never swaps the key of the private notes that are here', async () => {
    const d = device(cloud().make());
    await d.add('/Private_Notes/_vault.json', '{"mine":1}');
    vi.setSystemTime(NOW + DAY);
    await merge(d, { name: 'x.hacer.json', text: serializeBackup(buildBackup([{ path: '/Private_Notes/_vault.json', content: '{"theirs":1}' }])) });
    expect((await d.live())['/Private_Notes/_vault.json']).toBe('{"mine":1}');
  });
});

describe('3. A backup has the attachments in it, or says it doesn’t', () => {
  const PNG = `data:image/png;base64,${'iVBORw0KGgo'.repeat(50)}`;
  const PATH = '/_attachments/id-T/photo.png.b64';
  const setup = async () => {
    const c = cloud();
    const a = device(c.make());
    await a.add('/Inbox/T.md', task('T'));
    await a.add(PATH, PNG);
    await a.add('/_attachments/id-T/scan.pdf.b64', 'data:application/pdf;base64,JVBERi0');
    await a.mirror.start();
    const b = device(c.make());
    await b.mirror.start();
    expect((await b.live())[PATH]).toMatch(LAZY_STUB_PREFIX);
    return { c, a, b };
  };
  for (const kind of ['json', 'zip'] as const) {
    it(`an unopened one is fetched first, and restores offline to a new device (${kind})`, async () => {
      const { a, b } = await setup();
      const out = await makeBackup(kind, b.mirror, { files: b.db.files, everything: true });
      expect(isComplete(out)).toBe(true);
      expect(new TextDecoder().decode(out.data)).not.toContain(LAZY_STUB_PREFIX);
      const fresh = device(cloud().make());
      const { items, plan } = await previewRestore({ name: out.name, bytes: out.data }, fresh.db.files, 'replace');
      await applyRestore(items, fresh.db.files, 'replace', plan);
      expect(await fresh.live()).toEqual(await a.live());
    });
    it(`one that can’t be fetched makes it incomplete, so erasing stays off (${kind})`, async () => {
      const { c, b } = await setup();
      c.online = false;
      const out = await makeBackup(kind, b.mirror, { files: b.db.files, everything: true });
      b.mirror.stop();
      expect(isComplete(out)).toBe(false);
      expect(out.missing).toHaveLength(2);
      expect(out.name).toContain('(incomplete)');
      expect(backupProblem(out)).toContain('photo.png');
    });
  }
  it('new tasks elsewhere are brought in before the backup for erasing', async () => {
    const { a, b } = await setup();
    await a.add('/Inbox/New.md', task('New'));
    await a.mirror.sync();
    const out = await makeBackup('zip', b.mirror, { files: b.db.files, everything: true });
    expect((await unzip(out.data)).map((f) => f.name)).toContain('/Inbox/New.md');
  });
  it('a placeholder in an old backup never replaces or deletes the real attachment', async () => {
    const { a, b } = await setup();
    const old = await oldSnapshot(b, 'json');
    const before = await a.live();
    for (const mode of ['merge', 'replace'] as const) {
      const { items, plan } = await previewRestore(old, a.db.files, mode);
      expect(plan.stats.removed).toBe(0);
      await applyRestore(items, a.db.files, mode, plan);
      expect(await a.live()).toEqual(before);
    }
    const empty = device(cloud().make());
    expect((await merge(empty, old)).missingAttachments).toContain(PATH);
    expect((await empty.live())[PATH]).toBeUndefined();
  });
});

describe('4. Clear this device', () => {
  it('tasks from the app’s old database don’t come back after a restart', async () => {
    vi.resetModules();
    const legacy = createLocalDb('smart-triage-files');
    await legacy.files.put({ path: '/Inbox/Old.md', content: task('Old'), rev: null, dirty: true, deleted: false, mtime: 1 });
    const { localDb, migrateLegacyDb, eraseLocalDbs } = await import('../src/storage/db');
    expect(await migrateLegacyDb()).toBe(true);
    expect(await localDb.files.all()).toHaveLength(1);
    await eraseLocalDbs();
    expect(await Dexie.exists('smart-triage-files')).toBe(false);
    const restarted: LocalDb = createLocalDb('hacer-files');
    expect(await copyLegacyDb('smart-triage-files', restarted)).toBe(false);
    expect(await restarted.files.all()).toEqual([]);
  });

  for (const platform of ['tauri', 'capacitor'] as const)
    it(`signs out of everything on ${platform}, GitHub and the sync passphrase too`, async () => {
      vi.resetModules();
      const store = new Map<string, string>([...DEVICE_SECRETS, 'ai_key_groq'].map((k) => [k, 'dummy']));
      vi.doMock('../src/adapters/platform', () => ({ platform }));
      vi.doMock('../src/storage/db', () => ({ localDb: { kv: { get: async () => undefined, set: async () => {}, del: async () => {} } }, eraseLocalDbs: async () => {} }));
      vi.doMock('@tauri-apps/api/core', () => ({ invoke: async (cmd: string, a: { name: string }) => (cmd === 'secret_delete' ? void store.delete(a.name) : cmd === 'secret_get' ? store.get(a.name) ?? null : null) }));
      vi.doMock('@aparajita/capacitor-secure-storage', () => ({ SecureStorage: { get: async (k: string) => store.get(k) ?? null, remove: async (k: string) => store.delete(k) } }));
      vi.doMock('../src/adapters/nativePlugin', () => ({ TriageNative: { resetNative: async () => {} } }));
      vi.stubGlobal('location', { reload: () => {} });
      const { resetDevice } = await import('../src/app/reset');
      const { githubToken } = await import('../src/storage/github');
      expect(await githubToken()).toBe('dummy');
      await resetDevice(null);
      expect([...store.keys()]).toEqual([]);
      expect(await githubToken()).toBe(null);
      vi.doUnmock('../src/adapters/platform'); vi.doUnmock('../src/storage/db'); vi.doUnmock('@tauri-apps/api/core'); vi.doUnmock('@aparajita/capacitor-secure-storage'); vi.doUnmock('../src/adapters/nativePlugin');
      vi.resetModules();
    });
});

describe('5. Reset settings', () => {
  it.each(['dropbox', 'gdrive', 'github', 'file'] as const)('keeps syncing with %s the way you set it, across a reload', async (syncProvider) => {
    const { localDb } = await import('../src/storage/db');
    await localDb.kv.set('settings', { ...DEFAULT_SETTINGS, deviceId: 'me', theme: 'night', focusLimit: 10, syncProvider, syncWifiOnly: true, syncEvery: -1, syncSendAfter: 300 });
    await localDb.kv.set('settings', keptOnReset(await localDb.kv.get('settings')));
    await settings.load();
    expect(settings.get()).toMatchObject({ deviceId: 'me', syncProvider, syncWifiOnly: true, syncEvery: -1, syncSendAfter: 300, theme: DEFAULT_SETTINGS.theme, focusLimit: DEFAULT_SETTINGS.focusLimit });
  });
});

describe('6. Names that differ only in capitals', () => {
  it('stay one file through a restore and a sync', async () => {
    const c = cloud();
    const d = device(c.make());
    await d.add('/Inbox/Plan.md', task('Plan'));
    await d.mirror.start();
    const input = { name: 'x.zip', bytes: zip([{ name: '/inbox/plan.md', content: task('Plan', { urgency_score: 5 }) }]) };
    const { items, plan } = await previewRestore(input, d.db.files, 'replace');
    await applyRestore(items, d.db.files, 'replace', plan);
    await d.mirror.sync();
    expect(Object.keys(await d.live())).toEqual(['/Inbox/Plan.md']);
    expect((await d.read('/Inbox/Plan.md')).urgency_score).toBe(5);
    expect(c.files.size).toBe(1);
    expect([...c.files.values()][0].content).toContain('urgency_score: 5');
  });
  it('a double left by the old bug is tidied, without deleting it in the cloud', () => {
    const f = (path: string, rev: string | null): LocalFile => ({ path, content: task('Plan'), rev, dirty: false, deleted: false, mtime: 1 });
    const plan = planRestore([{ path: '/Inbox/Plan.md', content: task('Plan', { notes: 'new' }), mtime: 2 }], [f('/inbox/plan.md', null), f('/Inbox/Plan.md', '7')], 'replace');
    expect(plan.forget).toEqual(['/inbox/plan.md']);
    expect(plan.put.map((x) => [x.path, x.rev, x.deleted])).toEqual([['/Inbox/Plan.md', '7', false]]);
    expect(plan.removes).toEqual([]);
  });
});

describe('7. An older copy of the shared file put in its place', () => {
  const setup = async () => {
    const s = sharedFile();
    const [a, b] = [device(s.drive()), device(s.drive())];
    await a.add('/Inbox/T.md', task('T'));
    await a.add('/Inbox/Gone.md', task('Gone'));
    await a.mirror.start();
    await b.mirror.start();
    return { ...s, a, b, older: s.f.disk };
  };
  it('doesn’t reopen a finished task or bring a deleted one back, on any device', async () => {
    const { f, a, b, older } = await setup();
    vi.setSystemTime(NOW + 60_000);
    await a.edit('/Inbox/T.md', { status: 'done' });
    await a.db.files.modify('/Inbox/Gone.md', (now) => ({ ...now!, deleted: true, dirty: false }));
    await a.mirror.sync();
    await b.mirror.sync();
    f.disk = older;
    await b.edit('/Inbox/T.md', { notes: 'typed meanwhile' });
    for (const d of [b, a, b]) await d.mirror.sync();
    for (const d of [a, b]) {
      expect(Object.keys(await d.live())).toEqual(['/Inbox/T.md']);
      expect(await d.read('/Inbox/T.md')).toMatchObject({ status: 'done' });
      expect((await d.read('/Inbox/T.md')).notes).toContain('typed meanwhile');
    }
    expect(parseBackup(f.disk!).files['/inbox/t.md'].content).toMatch(/^status: "?done/m);
    expect(parseBackup(f.disk!).files['/inbox/gone.md']).toBeUndefined();
  });
  it('restoring an older backup on purpose does go to the other devices', async () => {
    const { a, b, older } = await setup();
    vi.setSystemTime(NOW + 60_000);
    await a.edit('/Inbox/T.md', { status: 'done' });
    await a.mirror.sync();
    await b.mirror.sync();
    const { items, plan } = await previewRestore({ name: 'x.hacer.json', text: older! }, a.db.files, 'replace');
    await applyRestore(items, a.db.files, 'replace', plan);
    await a.mirror.sync();
    await b.mirror.sync();
    for (const d of [a, b]) expect((await d.read('/Inbox/T.md')).status).toBe('todo');
  });
  it('a device whose clock is behind is still heard', async () => {
    const { a, b } = await setup();
    await a.edit('/Inbox/T.md', { urgency_score: 4 });
    await a.mirror.sync();
    await b.mirror.sync();
    vi.setSystemTime(NOW - DAY);
    await b.edit('/Inbox/T.md', { status: 'done' });
    await b.mirror.sync();
    vi.setSystemTime(NOW + 1000);
    await a.mirror.sync();
    expect(await a.read('/Inbox/T.md')).toMatchObject({ status: 'done', urgency_score: 4 });
  });
  it('a file from an older version of the app (no version numbers) syncs as before', async () => {
    const { f, a } = await setup();
    const old = parseBackup(f.disk!);
    for (const e of Object.values(old.files)) delete e.version;
    const t = old.files['/inbox/t.md'];
    t.content = t.content.replace('todo', 'doing');
    t.rev = contentRev(t.content);
    f.disk = serializeBackup(old);
    await a.mirror.sync();
    expect((await a.read('/Inbox/T.md')).status).toBe('doing');
  });
});
