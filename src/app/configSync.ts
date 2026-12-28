// Syncs categories, @contexts, and saved views across devices via /_config/taxonomy.json.
import { TAXONOMY_PATH, isTaxonomyPath, parseTaxonomy, serializeTaxonomy, taxonomyFingerprint } from '../core';
import type { LocalDb, LocalFile } from '../storage/repo';
import { settings, type AppSettings } from './settings';

export function startConfigSync(db: LocalDb, onDirty: () => void): () => void {
  let applyingRemote = false;
  let lastLocalFp = taxonomyFingerprint(settings.get());
  let lastRemoteRaw: string | null = null;

  const hydrateFromFiles = async (files: LocalFile[]) => {
    const f = files.find((x) => !x.deleted && isTaxonomyPath(x.path));
    if (!f) return;
    if (f.content === lastRemoteRaw) return;
    const parsed = parseTaxonomy(f.content);
    if (!parsed) return;
    lastRemoteRaw = f.content;
    const remoteFp = taxonomyFingerprint(parsed);
    const cur = settings.get();
    const curFp = taxonomyFingerprint(cur);
    if (remoteFp === curFp) {
      lastLocalFp = remoteFp;
      return;
    }
    applyingRemote = true;
    try {
      lastLocalFp = remoteFp;
      await settings.update({
        categories: parsed.categories,
        contexts: parsed.contexts,
        savedViews: parsed.savedViews,
      });
    } finally {
      applyingRemote = false;
    }
  };

  const persistLocal = async (s: AppSettings) => {
    if (applyingRemote) return;
    const fp = taxonomyFingerprint(s);
    if (fp === lastLocalFp) return;
    lastLocalFp = fp;
    const existing = await db.files.get(TAXONOMY_PATH);
    const content = serializeTaxonomy({ categories: s.categories, contexts: s.contexts, savedViews: s.savedViews });
    lastRemoteRaw = content;
    await db.files.put({
      path: TAXONOMY_PATH,
      content,
      rev: existing?.rev ?? null,
      dirty: true,
      deleted: false,
      mtime: Date.now(),
      base: existing?.base,
      syncedAt: existing?.syncedAt,
    });
    onDirty();
  };

  // On boot: hydrate from synced taxonomy file if present; otherwise seed it when user already has custom values.
  void db.files.all().then(async (files) => {
    const f = files.find((x) => !x.deleted && isTaxonomyPath(x.path));
    if (f) {
      await hydrateFromFiles(files);
    } else {
      const s = settings.get();
      const content = serializeTaxonomy({ categories: s.categories, contexts: s.contexts, savedViews: s.savedViews });
      lastRemoteRaw = content;
      await db.files.put({ path: TAXONOMY_PATH, content, rev: null, dirty: true, deleted: false, mtime: Date.now() });
      onDirty();
    }
  });

  const offFiles = db.files.subscribe((files) => {
    void hydrateFromFiles(files);
  });
  const offSettings = settings.subscribe((s) => {
    void persistLocal(s);
  });

  return () => {
    offFiles();
    offSettings();
  };
}
