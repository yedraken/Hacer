// Mirrors the local file store with the cloud folder, one file per task (spec §1–2).
// Conflicts use Dropbox revs: an upload names the rev it was based on, so nothing is overwritten
// silently. When both sides changed, the newer edit wins.
import { DROPS, isHistoryPath, isJournalPath, isTaxonomyPath, merge3, mergeJournals, mergeLogs, mergeTaxonomy, originalOfConflict } from '../core';
import { LAZY_STUB_PREFIX, isAttachmentPath, isLazyStub } from '../app/attachments';
import type { FileStore, KeyValue, LocalFile } from '../storage/repo';
import { ConflictError, NotFoundError, StorageAuthError, type RemoteEntry, type StorageAdapter } from '../storage/storageAdapter';
import { LockedError } from './crypto';
import { syncLog } from './syncLog';

/** Transforms file content on its way to/from the cloud (encryption). Identity when off. */
export interface Codec {
  encode(plain: string): Promise<string>;
  decode(remote: string): Promise<string>;
}
const PLAIN: Codec = { encode: async (s) => s, decode: async (s) => s };

export type SyncStatus = 'off' | 'syncing' | 'idle' | 'offline' | 'error' | 'locked' | 'waiting';

export interface MirrorOptions {
  adapter: StorageAdapter;
  files: FileStore;
  kv: KeyValue;
  useLongpoll: boolean;
  /** Called with the text of each claimed drop file (spec §6). Must save it durably before resolving. */
  onDrop: (text: string, name: string) => Promise<void>;
  onStatus?: (s: SyncStatus) => void;
  onFolders?: (folders: string[]) => void;
  codec?: Codec;
  /** Runs before each sync; return false to pause (e.g. encrypted and not unlocked yet). */
  prepare?: () => Promise<boolean>;
  /** False = hold off for now (e.g. "Wi-Fi only" on mobile data). */
  allowed?: () => boolean;
  /** Seconds between checks for remote changes: 0 = live (long-poll where available), -1 = manual only. */
  checkEvery?: () => number;
  /** Seconds after a local edit before sending it: -1 = don't send automatically (on leave / Sync now). */
  sendAfter?: () => number;
}

const CURSOR_KEY = 'dbx_cursor';
const LAST_SYNC_KEY = 'last_sync';
const FOLDERS_KEY = 'dbx_folders';
const DEBOUNCE_MS = 3_000;
const RETRY_MS = [5_000, 15_000, 60_000, 300_000];

const isDrop = (p: string) => p.toLowerCase().startsWith(`/${DROPS.toLowerCase()}/`) || p.toLowerCase().startsWith('/drop_folder/');
// Task and note files, per-project settings, history logs and the bin index.
const isTask = (p: string) => {
  const l = p.toLowerCase();
  return !isDrop(p) && (l.endsWith('.md') || l.endsWith('/_project.yaml') || isHistoryPath(p) || l === '/_trash/_index.json' || (l.startsWith('/_config/') && /\.(json|ya?ml)$/.test(l)) || (l.startsWith('/_attachments/') && /\.b64$/.test(l)) || (l.startsWith('/private_notes/') && (l.endsWith('.md.enc') || l.endsWith('/_vault.json'))));
};
const idOf = (content: string) => /^id:\s*["']?([^"'\s]+)/m.exec(content)?.[1] ?? null;

export class Mirror {
  private running = false;
  private chain: Promise<void> = Promise.resolve();
  private debounce: ReturnType<typeof setTimeout> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private retryIndex = 0;
  private remoteMeta = new Map<string, RemoteEntry>(); // lower path → entry
  private status: SyncStatus = 'off';
  private cursor: string | null = null;

  constructor(private o: MirrorOptions) {}

  private get codec(): Codec {
    return this.o.codec ?? PLAIN;
  }

  get adapter(): StorageAdapter {
    return this.o.adapter;
  }

  get isRunning(): boolean {
    return this.running;
  }

  private set(s: SyncStatus) {
    if (s !== this.status) this.o.onStatus?.((this.status = s));
  }

  async start(): Promise<void> {
    if (this.running || !(await this.o.adapter.isConnected())) return;
    this.running = true;
    this.cursor = (await this.o.kv.get<string>(CURSOR_KEY)) ?? null;
    this.o.onFolders?.((await this.o.kv.get<string[]>(FOLDERS_KEY)) ?? []);
    syncLog.info(this.o.adapter.name, 'start', `Starting sync (cursor=${this.cursor ? 'saved' : 'full'})`);
    try {
      await this.o.adapter.createFolder(`/${DROPS}`);
    } catch (e) {
      if (e instanceof StorageAuthError) {
        syncLog.recordError(this.o.adapter.name, 'mkdir', e);
        this.running = false;
        this.set('error');
        return;
      }
      syncLog.warn(this.o.adapter.name, 'mkdir', `Could not ensure /${DROPS}: ${e instanceof Error ? e.message : String(e)}`);
    }
    await this.sync();
    if (this.running && (this.o.useLongpoll || this.o.checkEvery)) void this.longpoll();
  }

  stop(): void {
    if (this.running) syncLog.info(this.o.adapter.name, 'stop', 'Sync stopped.');
    this.running = false;
    if (this.debounce) clearTimeout(this.debounce);
    if (this.retry) clearTimeout(this.retry);
    this.set('off');
  }

  /**
   * Point at another drive (Dropbox ⇄ Google Drive ⇄ GitHub ⇄ Backup File) without reloading the app.
   * Every local file loses its old revision and is marked to upload, so the new drive gets a full copy;
   * nothing from the old drive's revision numbers is sent to the new one.
   */
  async switchAdapter(next: StorageAdapter): Promise<void> {
    const prevName = this.o.adapter.name;
    this.stop();
    this.o.adapter = next;
    this.remoteMeta.clear();
    syncLog.clearError();
    syncLog.info(next.name, 'switch', `Switched sync provider from ${prevName} to ${next.name}`);
    await this.reset();
    await this.o.kv.del(FOLDERS_KEY);
    for (const f of await this.o.files.all()) {
      if (f.deleted) await this.o.files.remove(f.path);
      else if (f.rev || !f.dirty) await this.o.files.put({ ...f, rev: null, dirty: true });
    }
  }

  /** Forget the remote cursor (e.g. after signing in to a different account). */
  async reset(): Promise<void> {
    this.cursor = null;
    await this.o.kv.del(CURSOR_KEY);
  }

  markDirty(): void {
    if (!this.running) return;
    if (this.debounce) clearTimeout(this.debounce);
    const after = this.o.sendAfter?.() ?? DEBOUNCE_MS / 1000;
    if (after < 0) return; // sent when you leave the app, or on Sync now
    this.debounce = setTimeout(() => void this.sync(), after * 1000);
  }

  /** Pull, push, then process drops. Calls are queued, never concurrent. */
  sync(): Promise<void> {
    this.chain = this.chain.then(() => this.cycle()).catch((e) => {
      syncLog.recordError(this.o.adapter.name, 'sync', e);
    });
    return this.chain;
  }

  /** When the last sync finished without errors (epoch ms), for the Sync page. */
  async lastSync(): Promise<number | null> {
    return (await this.o.kv.get<number>(LAST_SYNC_KEY)) ?? null;
  }

  /** Local changes not uploaded yet. */
  async pendingCount(): Promise<number> {
    return (await this.o.files.all()).filter((f) => (f.dirty || f.deleted) && isTask(f.path)).length;
  }

  private async cycle(): Promise<void> {
    if (!this.running) {
      // Allow manual "Sync now" to restart after an auth/permission fix if still connected.
      if (await this.o.adapter.isConnected().catch(() => false)) {
        this.running = true;
      } else {
        return;
      }
    }
    if (this.o.allowed && !this.o.allowed()) {
      this.set('waiting');
      syncLog.info(this.o.adapter.name, 'sync', 'Paused (waiting for Wi-Fi)');
      return;
    }
    const provider = this.o.adapter.name;
    const started = Date.now();
    this.set('syncing');
    try {
      if (this.o.prepare && !(await this.o.prepare())) {
        this.set('locked');
        syncLog.warn(provider, 'sync', 'Sync paused: encrypted vault is locked (enter passphrase)');
        return;
      }
      const pullStats = await this.pull();
      const pushStats = await this.push();
      for (const d of pullStats.drops) await this.claimDrop(d);
      // If the adapter tracks its own cursor after our pushes (e.g. GitHub commit SHA / FileSync), persist it.
      const nextCursor = this.o.adapter.currentCursor?.();
      if (nextCursor && nextCursor !== this.cursor) {
        this.cursor = nextCursor;
        await this.o.kv.set(CURSOR_KEY, nextCursor);
      }
      this.retryIndex = 0;
      await this.o.kv.set(LAST_SYNC_KEY, Date.now());
      syncLog.clearError();
      const ms = Date.now() - started;
      const parts: string[] = [];
      if (pullStats.downloaded) parts.push(`↓${pullStats.downloaded}`);
      if (pullStats.deleted) parts.push(`-${pullStats.deleted} remote`);
      if (pushStats.uploaded) parts.push(`↑${pushStats.uploaded}`);
      if (pushStats.deleted) parts.push(`-${pushStats.deleted} local`);
      if (pushStats.merged) parts.push(`⇄${pushStats.merged} merged`);
      if (pullStats.drops.length) parts.push(`${pullStats.drops.length} drop(s)`);
      syncLog.info(provider, 'sync', parts.length ? `Synced (${parts.join(', ')}) in ${ms}ms` : `Up to date (${ms}ms)`);
      this.set('idle');
    } catch (e) {
      if (e instanceof StorageAuthError) {
        syncLog.recordError(provider, 'sync', e);
        this.running = false;
        this.set('error');
        return;
      }
      if (e instanceof LockedError) {
        this.set('locked'); // waits for the passphrase; unlocking calls sync()
        return;
      }
      const err = syncLog.recordError(provider, 'sync', e);
      const offline = typeof navigator !== 'undefined' && !navigator.onLine;
      this.set(offline ? 'offline' : 'error');
      const delay = RETRY_MS[Math.min(this.retryIndex++, RETRY_MS.length - 1)];
      syncLog.warn(provider, 'retry', `Will retry in ${Math.round(delay / 1000)}s (${err.message})`);
      if (this.retry) clearTimeout(this.retry);
      this.retry = setTimeout(() => void this.sync(), delay);
    }
  }

  private async pull(): Promise<{ drops: RemoteEntry[]; downloaded: number; deleted: number }> {
    const r = await this.o.adapter.list(this.cursor);
    const local = await this.o.files.all();
    const byLower = new Map(local.map((f) => [f.path.toLowerCase(), f] as const));
    const drops: RemoteEntry[] = [];
    const conflicts: { entry: RemoteEntry; original: string }[] = [];
    let downloaded = 0;
    let deleted = 0;

    if (r.reset) {
      this.remoteMeta.clear();
      // Anything we had uploaded that no longer exists remotely was deleted elsewhere.
      const remote = new Set(r.files.map((f) => f.path.toLowerCase()));
      for (const f of local) {
        if (f.rev && !f.dirty && !f.deleted && !remote.has(f.path.toLowerCase())) {
          await this.o.files.remove(f.path);
          deleted++;
        }
      }
    }

    for (const lower of r.deleted) {
      this.remoteMeta.delete(lower);
      const f = byLower.get(lower);
      if (!f) continue;
      if (f.dirty) await this.o.files.put({ ...f, rev: null }); // edited here: re-create remotely
      else {
        await this.o.files.remove(f.path);
        deleted++;
      }
    }

    for (const e of r.files) {
      const lower = e.path.toLowerCase();
      this.remoteMeta.set(lower, e);
      if (isDrop(e.path)) {
        if (lower.endsWith('.txt')) drops.push(e);
        continue;
      }
      if (!isTask(e.path)) continue;
      const original = originalOfConflict(e.path);
      if (original) {
        conflicts.push({ entry: e, original });
        continue;
      }
      const f = byLower.get(lower);
      if (f && f.rev === e.rev) continue;
      if (f && (f.dirty || f.deleted)) continue; // resolved during push
      // Lazy attachment sync: store a tiny stub instead of downloading megabytes eagerly; fetched on tap.
      if (isAttachmentPath(e.path)) {
        if (f && f.path !== e.path) await this.o.files.remove(f.path);
        await this.o.files.put({
          path: e.path,
          content: `${LAZY_STUB_PREFIX}${e.rev}`,
          rev: e.rev,
          dirty: false,
          deleted: false,
          mtime: e.serverModified,
        });
        downloaded++;
        continue;
      }
      const dl = await this.o.adapter.download(e.path);
      const content = await this.codec.decode(dl.content);
      if (f && f.path !== e.path) await this.o.files.remove(f.path); // case-only rename elsewhere
      await this.o.files.put({ path: e.path, content, rev: dl.rev, dirty: false, deleted: false, mtime: e.serverModified, base: content });
      downloaded++;
    }
    // Desktop Dropbox / Drive clients leave "(… conflicted copy …)" files when two devices save at
    // once: fold each into the original and delete it, so you never see the duplicate.
    for (const c of conflicts) {
      await this.eatConflictCopy(c.entry, c.original).catch((err) => {
        syncLog.warn(this.o.adapter.name, 'conflict', `Could not fold conflict copy ${c.entry.path}: ${err instanceof Error ? err.message : String(err)}`);
      });
    }

    if (r.folders.length || r.reset) {
      const prev = r.reset ? [] : ((await this.o.kv.get<string[]>(FOLDERS_KEY)) ?? []);
      const folders = [...new Set([...prev, ...r.folders.map((p) => p.replace(/^\/+/, ''))])].filter((p) => p && p.toLowerCase() !== DROPS.toLowerCase());
      await this.o.kv.set(FOLDERS_KEY, folders);
      this.o.onFolders?.(folders);
    }
    this.cursor = r.cursor;
    await this.o.kv.set(CURSOR_KEY, r.cursor);
    return { drops, downloaded, deleted };
  }

  /** On-demand fetch for lazy-synced attachment stubs. */
  async fetchFileNow(path: string): Promise<string | null> {
    const existing = await this.o.files.get(path);
    if (existing && !existing.deleted && !isLazyStub(existing.content)) return existing.content;
    if (!(await this.o.adapter.isConnected().catch(() => false))) return null;
    if (this.o.prepare && !(await this.o.prepare())) return null;
    try {
      const dl = await this.o.adapter.download(path);
      const content = await this.codec.decode(dl.content);
      await this.o.files.put({
        path,
        content,
        rev: dl.rev,
        dirty: false,
        deleted: false,
        mtime: Date.now(),
        base: content,
      });
      return content;
    } catch {
      return null;
    }
  }

  private async push(): Promise<{ uploaded: number; deleted: number; merged: number }> {
    const pending = (await this.o.files.all()).filter((f) => f.dirty || f.deleted);
    let uploaded = 0;
    let deleted = 0;
    let merged = 0;
    for (const f of pending) {
      if (f.deleted) {
        await this.pushDelete(f);
        deleted++;
      } else {
        const wasMerged = await this.pushUpload(f);
        if (wasMerged) merged++;
        else uploaded++;
      }
    }
    return { uploaded, deleted, merged };
  }

  private async pushDelete(f: LocalFile): Promise<void> {
    if (!f.rev) return this.o.files.remove(f.path);
    try {
      await this.o.adapter.remove(f.path, f.rev);
      await this.o.files.remove(f.path);
    } catch (e) {
      if (e instanceof NotFoundError) return this.o.files.remove(f.path);
      if (e instanceof ConflictError) {
        // Edited elsewhere after we deleted: keep their newer version.
        const dl = await this.o.adapter.download(f.path);
        return this.o.files.put({ ...f, content: await this.codec.decode(dl.content), rev: dl.rev, dirty: false, deleted: false, mtime: Date.now() });
      }
      throw e;
    }
  }

  private async pushUpload(f: LocalFile): Promise<boolean> {
    if (isLazyStub(f.content)) {
      await this.o.files.put({ ...f, dirty: false });
      return false;
    }
    const body = await this.codec.encode(f.content);
    try {
      const { rev } = await this.o.adapter.upload(f.path, body, f.rev);
      await this.o.files.put({ ...f, rev, dirty: false, base: f.content });
      return false;
    } catch (e) {
      if (!(e instanceof ConflictError)) throw e;
      syncLog.info(this.o.adapter.name, 'merge', `Resolving conflict on ${f.path}`);
      if (isHistoryPath(f.path) || isJournalPath(f.path) || isTaxonomyPath(f.path)) {
        // History logs merge as a union of lines; daily journals habit by habit (S25); taxonomy cleanly merges categories/contexts/views.
        const theirs = await this.o.adapter.download(f.path);
        const theirText = await this.codec.decode(theirs.content);
        const merged = isJournalPath(f.path) ? mergeJournals(theirText, f.content) : isTaxonomyPath(f.path) ? mergeTaxonomy(theirText, f.content) : mergeLogs(theirText, f.content);
        const { rev } = await this.o.adapter.upload(f.path, await this.codec.encode(merged), theirs.rev);
        await this.o.files.put({ ...f, content: merged, rev, dirty: false });
        return true;
      }
      if (!f.rev) {
        const theirs0 = await this.o.adapter.download(f.path);
        const theirContent = await this.codec.decode(theirs0.content);
        const mine = idOf(f.content);
        if (mine && mine === idOf(theirContent)) {
          // Same task made on two devices (e.g. the next copy of a repeating task): one survives.
          await this.o.files.put({ path: f.path, content: theirContent, rev: theirs0.rev, dirty: false, deleted: false, mtime: Date.now() });
          return true;
        }
        if (/\/_vault\.json$/i.test(f.path)) {
          // Private notes set up on two devices before they synced: the first vault wins.
          await this.o.files.put({ path: f.path, content: theirContent, rev: theirs0.rev, dirty: false, deleted: false, mtime: Date.now() });
          return true;
        }
        // Another device created a different file with the same name: keep both.
        const taken = new Set((await this.o.files.all()).map((x) => x.path.toLowerCase()));
        const numbered = (n: number) => f.path.replace(/(\.md\.enc|\.[^./]+)?$/i, (ext) => ` (${n})${ext}`);
        let n = 2;
        let alt = numbered(n);
        while (taken.has(alt.toLowerCase()) || this.remoteMeta.has(alt.toLowerCase())) alt = numbered(++n);
        await this.o.files.remove(f.path);
        const { rev } = await this.o.adapter.upload(alt, body, null);
        await this.o.files.put({ ...f, path: alt, rev, dirty: false });
        // And fetch theirs.
        const theirs = await this.o.adapter.download(f.path);
        await this.o.files.put({ path: f.path, content: await this.codec.decode(theirs.content), rev: theirs.rev, dirty: false, deleted: false, mtime: Date.now() });
        return true;
      }
      const theirs = await this.o.adapter.download(f.path);
      if (f.path.toLowerCase().endsWith('.md')) {
        // Both edited the same task: merge field by field against the last synced version, so a
        // date changed on the phone and a step ticked on the laptop both survive.
        const merged = merge3(f.base ?? null, f.content, await this.codec.decode(theirs.content));
        const { rev } = await this.o.adapter.upload(f.path, await this.codec.encode(merged), theirs.rev);
        await this.o.files.put({ ...f, content: merged, rev, dirty: false, base: merged, mtime: Date.now() });
        return true;
      }
      // Other files: newer edit wins.
      const theirTime = this.remoteMeta.get(f.path.toLowerCase())?.serverModified ?? Date.now();
      if (f.mtime > theirTime) {
        const { rev } = await this.o.adapter.upload(f.path, body, theirs.rev);
        await this.o.files.put({ ...f, rev, dirty: false });
      } else {
        await this.o.files.put({ ...f, content: await this.codec.decode(theirs.content), rev: theirs.rev, dirty: false });
      }
      return true;
    }
  }

  private async eatConflictCopy(e: RemoteEntry, original: string): Promise<void> {
    const copy = await this.codec.decode((await this.o.adapter.download(e.path)).content);
    const local = (await this.o.files.all()).find((f) => f.path.toLowerCase() === original.toLowerCase() && !f.deleted);
    if (local) {
      const merged = isJournalPath(original)
        ? mergeJournals(local.content, copy)
        : isTaxonomyPath(original)
          ? mergeTaxonomy(local.content, copy)
          : isHistoryPath(original)
            ? mergeLogs(local.content, copy)
            : original.toLowerCase().endsWith('.md')
              ? merge3(null, local.content, copy)
              : local.content;
      if (merged !== local.content) await this.o.files.put({ ...local, content: merged, dirty: true, mtime: Date.now() });
    } else {
      // The original is gone: the copy becomes it.
      await this.o.files.put({ path: original, content: copy, rev: null, dirty: true, deleted: false, mtime: Date.now() });
    }
    await this.o.adapter.remove(e.path, e.rev).catch(() => {});
  }

  /** Spec §6: read, claim by deleting (only one device wins), then triage into /Inbox/. */
  private async claimDrop(e: RemoteEntry): Promise<void> {
    let text: string;
    try {
      text = (await this.o.adapter.download(e.path)).content;
      await this.o.adapter.remove(e.path, e.rev);
    } catch (err) {
      if (err instanceof NotFoundError || err instanceof ConflictError) return; // another device took it
      throw err;
    }
    const name = e.path.split('/').pop() ?? 'drop.txt';
    if (text.trim()) await this.o.onDrop(text.trim(), name);
  }

  /** Checks for remote changes on the chosen schedule (Settings → Sync → "Check for changes"). */
  private async longpoll(): Promise<void> {
    while (this.running) {
      const every = this.o.checkEvery?.() ?? 0;
      if (every !== 0) {
        // Fixed interval, or manual (-1): wake every few seconds so a changed setting applies quickly.
        const started = Date.now();
        while (this.running && (every < 0 || Date.now() - started < every * 1000) && (this.o.checkEvery?.() ?? 0) === every) await new Promise((r) => setTimeout(r, 5_000));
        if (this.running && every > 0 && (this.o.checkEvery?.() ?? 0) === every) await this.sync();
        continue;
      }
      if (!this.o.useLongpoll || !this.cursor) {
        // Live on Android: syncs on open / focus / leave instead of holding a connection.
        await new Promise((r) => setTimeout(r, 5_000));
        continue;
      }
      try {
        const r = await this.o.adapter.waitForChanges(this.cursor, 90);
        if (r.changes && (this.o.checkEvery?.() ?? 0) === 0) await this.sync();
        if (r.backoffS) await new Promise((res) => setTimeout(res, r.backoffS! * 1000));
      } catch (e) {
        syncLog.warn(this.o.adapter.name, 'poll', `Change watch interrupted: ${e instanceof Error ? e.message : String(e)}`);
        await new Promise((r) => setTimeout(r, 30_000));
      }
    }
  }
}
