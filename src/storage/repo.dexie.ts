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
      subscribe: (cb) => live(() => db.files.toArray(), cb),
    },
    captures: {
      all: () => db.captures.orderBy('createdAt').toArray(),
      put: async (c) => void (await db.captures.put(c)),
      remove: async (id) => void (await db.captures.delete(id)),
      subscribe: (cb) => live(() => db.captures.orderBy('createdAt').toArray(), cb),
    },
    kv: {
      get: async <T,>(key: string) => (await db.kv.get(key))?.value as T | undefined,
      set: async (key, value) => void (await db.kv.put({ key, value })),
      del: async (key) => void (await db.kv.delete(key)),
    },
  };
}
