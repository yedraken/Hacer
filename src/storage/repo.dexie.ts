// IndexedDB (Dexie) implementation of the local file mirror.
import Dexie, { liveQuery, type Table } from 'dexie';
import type { Capture, LocalDb, LocalFile } from './repo';

class MirrorDb extends Dexie {
  files!: Table<LocalFile, string>;
  captures!: Table<Capture, string>;
  kv!: Table<{ key: string; value: unknown }, string>;

  constructor(name: string) {
    super(name);
    this.version(1).stores({ files: 'path, dirty, deleted', captures: 'id, createdAt', kv: 'key' });
  }
}

export function createLocalDb(name: string): LocalDb {
  const db = new MirrorDb(name);
  const live = <T,>(q: () => Promise<T>, cb: (v: T) => void) => {
    // liveQuery also sees writes from other windows (e.g. the Tauri quick-add popup).
    const sub = liveQuery(q).subscribe({ next: cb, error: (e) => console.error('store', e) });
    return () => sub.unsubscribe();
  };
  return {
    files: {
      all: () => db.files.toArray(),
      get: (p) => db.files.get(p),
      put: async (f) => void (await db.files.put(f)),
      bulkPut: async (fs) => void (await db.transaction('rw', db.files, () => db.files.bulkPut(fs))),
      remove: async (p) => void (await db.files.delete(p)),
      modify: (p, change) =>
        db.transaction('rw', db.files, async () => {
          const next = change(await db.files.get(p));
          if (next === null) await db.files.delete(p);
          else if (next) await db.files.put(next);
        }),
      modifyAll: (change) =>
        db.transaction('rw', db.files, async () => {
          const { put, forget } = change(await db.files.toArray());
          if (forget?.length) await db.files.bulkDelete(forget);
          if (put.length) await db.files.bulkPut(put);
        }),
      subscribe: (cb) => live(() => db.files.toArray(), cb),
    },
    captures: {
      all: () => db.captures.orderBy('createdAt').toArray(),
      put: async (c, nativeId) => {
        if (!nativeId) return void (await db.captures.put(c));
        // Only the head of the native FIFO can be replayed. Keep the receipt even
        // after triage removes the capture, in case the app died before the ack.
        const key = 'lastNativeCapture';
        await db.transaction('rw', db.captures, db.kv, async () => {
          if ((await db.kv.get(key))?.value === nativeId) return;
          await db.captures.put(c);
          await db.kv.put({ key, value: nativeId });
        });
      },
      remove: async (id) => void (await db.captures.delete(id)),
      subscribe: (cb) => live(() => db.captures.orderBy('createdAt').toArray(), cb),
    },
    destroy: async () => {
      db.close();
      await Dexie.delete(name);
    },
    kv: {
      get: async <T,>(key: string) => (await db.kv.get(key))?.value as T | undefined,
      set: async (key, value) => void (await db.kv.put({ key, value })),
      del: async (key) => void (await db.kv.delete(key)),
    },
  };
}

/** Delete a database by name; fine if there isn't one. */
export const deleteDb = (name: string): Promise<void> => Dexie.delete(name);

/** One-time copy from the database the app used under its old name. */
export async function copyLegacyDb(oldName: string, target: LocalDb): Promise<boolean> {
  if ((await target.kv.get<boolean>('legacyCopied')) || (await target.files.all()).length) return false;
  await target.kv.set('legacyCopied', true);
  if (!(await Dexie.exists(oldName))) return false;
  const old = new MirrorDb(oldName);
  try {
    const [files, captures, kv] = await Promise.all([old.files.toArray(), old.captures.toArray(), old.kv.toArray()]);
    await target.files.bulkPut(files);
    for (const c of captures) await target.captures.put(c);
    for (const { key, value } of kv) if (key !== 'legacyCopied') await target.kv.set(key, value);
    return files.length > 0;
  } finally {
    old.close();
  }
}
