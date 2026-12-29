// Mirrors the local file store with the cloud folder, one file per task (spec §1–2).
// Conflicts use Dropbox revs: an upload names the rev it was based on, so nothing is overwritten
// silently. When both sides changed a task, the two are merged field by field.
// You can edit while a sync is running: after every network call the file is looked at again
// (FileStore.modify), and anything you changed meanwhile stays, to be sent next time.
import { DROPS, isGoalPath, isHistoryPath, isJournalPath, isTaxonomyPath, merge3, mergeJournals, mergeLogs, mergeTaxonomy, originalOfConflict } from '../core';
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
/** Newest version of each file this device has seen (drives that number their versions). */
const SEEN_KEY = 'sync_seen';
const DEBOUNCE_MS = 3_000;
const RETRY_MS = [5_000, 15_000, 60_000, 300_000];

const isDrop = (p: string) => p.toLowerCase().startsWith(`/${DROPS.toLowerCase()}/`) || p.toLowerCase().startsWith('/drop_folder/');
// Task and note files, per-project settings, history logs and the bin index.
const isTask = (p: string) => {
  const l = p.toLowerCase();
  return !isDrop(p) && (l.endsWith('.md') || l.endsWith('/_project.yaml') || isHistoryPath(p) || l === '/_trash/_index.json' || (l.startsWith('/_config/') && /\.(json|ya?ml)$/.test(l)) || (l.startsWith('/_attachments/') && /\.b64$/.test(l)) || (l.startsWith('/private_notes/') && (l.endsWith('.md.enc') || l.endsWith('/_vault.json'))));
};
const idOf = (content: string) => /^id:\s*["']?([^"'\s]+)/m.exec(content)?.[1] ?? null;

interface Seen {
  store: string;
  v: Record<string, { v: number; gone?: true }>;
}

export class Mirror {
  private running = false;
  private chain: Promise<void> = Promise.resolve();
  private debounce: ReturnType<typeof setTimeout> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private retryIndex = 0;
  private remoteMeta = new Map<string, RemoteEntry>(); // lower path → entry
  private status: SyncStatus = 'off';
  private cursor: string | null = null;
  /** This sync took in something newer than the listing it started from. */
  private readAhead = false;
  private seen: Seen | null = null;
  private seenChanged = false;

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
    this.seen = null;
    await this.o.kv.del(SEEN_KEY);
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
      this.readAhead = false;
      const pullStats = await this.pull().finally(() => this.saveSeen());
      // Cut off half-way (offline, app closed), we don't know where we are: list everything next time.
      const tracks = !!this.o.adapter.currentCursor;
      if (tracks && (await this.o.files.all()).some((f) => f.dirty || f.deleted)) await this.reset();
      const pushStats = await this.push().finally(() => this.saveSeen());
      for (const d of pullStats.drops) await this.claimDrop(d);
      // If the adapter tracks its own cursor after our pushes (e.g. GitHub commit SHA / FileSync), persist it.
      if (tracks) {
        const next = this.readAhead ? null : this.o.adapter.currentCursor!();
        if (!next) await this.reset();
        else if (next !== this.cursor) {
          this.cursor = next;
          await this.o.kv.set(CURSOR_KEY, next);
        }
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

  // ---------- an older copy of a shared file put in place of the newer one ----------

  private async loadSeen(store: string | undefined): Promise<void> {
    if (!store) {
      this.seen = null;
      return;
    }
    if (!this.seen) this.seen = (await this.o.kv.get<Seen>(SEEN_KEY)) ?? null;
    if (this.seen?.store !== store) this.seen = { store, v: {} };
  }
  private note(path: string, version: number | undefined, gone = false): void {
    if (!this.seen || version === undefined || version < (this.seen.v[path.toLowerCase()]?.v ?? 0)) return;
    this.seen.v[path.toLowerCase()] = { v: version, ...(gone ? { gone: true as const } : {}) };
    this.seenChanged = true;
  }
  private async saveSeen(): Promise<void> {
    if (!this.seen || !this.seenChanged) return;
    this.seenChanged = false;
    await this.o.kv.set(SEEN_KEY, this.seen);
  }
  /** The drive has a version from before the one we already had from it. A restore is a new version, so it isn't this. */
  private isStale(path: string, version: number | undefined): boolean {
    const known = this.seen?.v[path.toLowerCase()];
    return version !== undefined && !!known && version < known.v;
  }

  private async send(path: string, content: string, rev: string | null): Promise<{ rev: string }> {
    const r = await this.o.adapter.upload(path, content, rev);
    this.note(path, r.version);
    return r;
  }
  private async erase(path: string, rev: string | null): Promise<void> {
    const r = await this.o.adapter.remove(path, rev);
    if (r) this.note(path, r.version, true);
  }

  private async pull(): Promise<{ drops: RemoteEntry[]; downloaded: number; deleted: number }> {
    const r = await this.o.adapter.list(this.cursor);
    await this.loadSeen(r.store);
    // These only report the net change since the cursor. Cut off half-way with the old cursor kept, a file we
    // already took that's deleted before the next try would never be mentioned: list everything then.
    if (this.o.adapter.currentCursor && r.files.length) await this.reset();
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
          // A shared backup file also says what was deleted. Missing without being deleted means another
          // device's older copy of the file replaced ours (OneDrive, Syncthing…): put the task back.
          const deletedAt = r.deletions?.get(f.path.toLowerCase());
          if (r.deletions && (deletedAt === undefined || this.isStale(f.path, deletedAt))) await this.o.files.modify(f.path, (now) => now && !now.deleted ? { ...now, rev: null, dirty: true } : undefined);
          else if (await this.dropLocal(f.path)) {
            this.note(f.path, deletedAt, true);
            deleted++;
          }
        } else if (f.rev && !remote.has(f.path.toLowerCase())) {
          // Edited here, gone there: goes back up as new. Deleted on both: nothing left to do.
          await this.o.files.modify(f.path, (now) => (!now || now.deleted ? null : { ...now, rev: null }));
        }
      }
    }

    for (const lower of r.deleted) {
      this.remoteMeta.delete(lower);
      const f = byLower.get(lower);
      if (!f) continue;
      if (await this.dropLocal(f.path)) deleted++;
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
      if (this.isStale(e.path, e.version) && f?.rev !== e.rev && !(f && isLazyStub(f.content))) {
        syncLog.warn(this.o.adapter.name, 'sync', `An older copy of ${e.path} came back; keeping the newer one`);
        // Ours goes over it (or it's deleted again), based on the old copy that's there now.
        if (f) await this.o.files.modify(f.path, (now) => (now ? { ...now, rev: e.rev, dirty: !now.deleted } : undefined));
        else if (this.seen?.v[lower]?.gone) await this.erase(e.path, e.rev).catch((err) => { if (!(err instanceof NotFoundError || err instanceof ConflictError)) throw err; });
        if (f || this.seen?.v[lower]?.gone) continue;
      }
      if (f && f.rev === e.rev) {
        this.note(e.path, e.version);
        continue;
      }
      if (f && (f.dirty || f.deleted)) continue; // resolved during push
      // Lazy attachment sync: store a tiny stub instead of downloading megabytes eagerly; fetched on tap.
      if (isAttachmentPath(e.path)) {
        if (f && f.path !== e.path) await this.o.files.remove(f.path);
        await this.putPulled({
          path: e.path,
          content: `${LAZY_STUB_PREFIX}${e.rev}`,
          rev: e.rev,
          dirty: false,
          deleted: false,
          mtime: e.serverModified,
        });
        this.note(e.path, e.version);
        downloaded++;
        continue;
      }
      const dl = await this.o.adapter.download(e.path);
      const content = await this.codec.decode(dl.content);
      if (f && f.path !== e.path) {
        // Case-only rename elsewhere. Edited here meanwhile: keep that, under the new name.
        let mine: LocalFile | undefined;
        await this.o.files.modify(f.path, (now) => ((mine = now), null));
        if (mine?.dirty) await this.o.files.put({ ...mine, path: e.path });
      }
      await this.putPulled({ path: e.path, content, rev: dl.rev, dirty: false, deleted: false, mtime: e.serverModified, base: content, syncedAt: Date.now() });
      this.note(e.path, e.version);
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

  /** Save a downloaded file, unless you've changed yours since: then the push merges the two. */
  private putPulled(f: LocalFile): Promise<void> {
    return this.o.files.modify(f.path, (now) => (now && (now.dirty || now.deleted) ? undefined : f));
  }

  /** Deleted elsewhere. Edited here: keep it and send it as new. Returns true if it's gone. */
  private async dropLocal(path: string): Promise<boolean> {
    let gone = true;
    await this.o.files.modify(path, (now) => {
      if (!now?.dirty || now.deleted) return null;
      gone = false;
      return { ...now, rev: null };
    });
    return gone;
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
      // Only in place of the placeholder: replaced or deleted meanwhile, that stays.
      await this.o.files.modify(path, (now) => (!now || (!now.deleted && isLazyStub(now.content)) ? { path, content, rev: dl.rev, dirty: false, deleted: false, mtime: now?.mtime ?? Date.now(), base: content, syncedAt: Date.now() } : undefined));
      return content;
    } catch {
      return null;
    }
  }

  /** Download every attachment that's only a placeholder here. Returns the ones that couldn't be fetched. */
  async fetchAttachments(onProgress?: (done: number, total: number) => void): Promise<string[]> {
    const pending = (await this.o.files.all()).filter((f) => !f.deleted && isLazyStub(f.content));
    const missing: string[] = [];
    for (const [i, f] of pending.entries()) {
      onProgress?.(i, pending.length);
      const content = await this.fetchFileNow(f.path);
      if (content === null || isLazyStub(content)) missing.push(f.path);
    }
    return missing;
  }

  private async push(): Promise<{ uploaded: number; deleted: number; merged: number }> {
    const pending = (await this.o.files.all()).filter((f) => f.dirty || f.deleted);
    let uploaded = 0;
    let deleted = 0;
    let merged = 0;
    for (const p of pending) {
      // Earlier uploads took a while: send what's there now.
      const f = await this.o.files.get(p.path);
      if (!f || !(f.dirty || f.deleted)) continue;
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
    // Made again under the same name while the delete was on its way: that one goes up as new.
    const gone = () => this.o.files.modify(f.path, (now) => (!now || now.deleted ? null : { ...now, rev: null, base: undefined, dirty: true }));
    if (!f.rev) return gone();
    try {
      await this.erase(f.path, f.rev);
      await gone();
    } catch (e) {
      if (e instanceof NotFoundError) return gone();
      if (e instanceof ConflictError) {
        // Edited elsewhere after we deleted: keep their newer version.
        const theirs = await this.fetchRemote(f.path);
        if (!theirs) return gone();
        return this.o.files.modify(f.path, (now) => (now && !now.deleted ? undefined : { ...f, content: theirs.content, base: theirs.content, rev: theirs.rev, dirty: false, deleted: false, mtime: Date.now(), syncedAt: Date.now() }));
      }
      throw e;
    }
  }

  /** The cloud's copy, decrypted; null if it isn't there. */
  private async fetchRemote(path: string): Promise<{ content: string; rev: string } | null> {
    try {
      const dl = await this.o.adapter.download(path);
      this.readAhead = true;
      return { content: await this.codec.decode(dl.content), rev: dl.rev };
    } catch (e) {
      if (e instanceof NotFoundError) return null;
      throw e;
    }
  }

  /** Two versions of a file that both came from `base`. Null = this kind of file isn't merged. */
  private combine(path: string, base: string | null, ours: string, theirs: string): string | null {
    // History logs merge as a union of lines; daily journals habit by habit (S25); taxonomy cleanly merges categories/contexts/views.
    if (isJournalPath(path)) return mergeJournals(theirs, ours);
    if (isTaxonomyPath(path)) return mergeTaxonomy(theirs, ours);
    if (isHistoryPath(path)) return mergeLogs(theirs, ours);
    // Field by field, so a date changed on the phone and a step ticked on the laptop both survive.
    if (path.toLowerCase().endsWith('.md')) return merge3(base, ours, theirs);
    return null;
  }

  /** The cloud now has `content` as `rev`, made from our `sent`. Edits since `sent` stay on top, still to send. */
  private uploaded(path: string, sent: LocalFile, content: string, rev: string): Promise<void> {
    return this.o.files.modify(path, (now) => {
      // Deleted (or moved) while it was uploading: the cloud's copy has to go too.
      if (!now) return { ...sent, content, rev, base: content, syncedAt: Date.now(), dirty: false, deleted: true, mtime: Date.now() };
      // With changes from elsewhere in it, a delete here has to look again (old rev → conflict).
      if (now.deleted) return content === sent.content ? { ...now, rev } : undefined;
      if (now.content === sent.content) return { ...now, content, rev, base: content, syncedAt: Date.now(), dirty: false };
      return { ...now, content: this.combine(path, sent.content, now.content, content) ?? now.content, rev, base: content, syncedAt: Date.now(), dirty: true };
    });
  }

  private async pushUpload(f: LocalFile): Promise<boolean> {
    const { path } = f;
    if (isLazyStub(f.content)) {
      await this.o.files.modify(path, (now) => (now && isLazyStub(now.content) ? { ...now, dirty: false } : undefined));
      return false;
    }
    // Remember what the first upload sends: if the app closes before the answer arrives, the next sync
    // can tell our own copy from someone else's.
    if (!f.rev && f.base === undefined) await this.o.files.modify(path, (now) => (now && !now.rev && now.base === undefined ? { ...now, base: f.content } : undefined));
    try {
      const { rev } = await this.send(path, await this.codec.encode(f.content), f.rev);
      await this.uploaded(path, f, f.content, rev);
      return false;
    } catch (e) {
      if (!(e instanceof ConflictError)) throw e;
      syncLog.info(this.o.adapter.name, 'merge', `Resolving conflict on ${path}`);
    }

    const theirs = await this.fetchRemote(path);
    if (!theirs) {
      // Deleted elsewhere, edited here: the edit wins.
      const { rev } = await this.send(path, await this.codec.encode(f.content), null);
      await this.uploaded(path, f, f.content, rev);
      return true;
    }
    // Made on two devices before either synced (rev null). The same task (e.g. the next copy of a repeating
    // one) is merged; private notes set up twice: the first vault wins; anything else keeps both.
    const mine = idOf(f.content);
    const isMerged = isHistoryPath(path) || isJournalPath(path) || isTaxonomyPath(path);
    if (!f.rev && !isMerged && f.content !== theirs.content) {
      if (/\/_vault\.json$/i.test(path)) {
        await this.o.files.put({ path, content: theirs.content, rev: theirs.rev, dirty: false, deleted: false, mtime: Date.now(), base: theirs.content, syncedAt: Date.now() });
        return true;
      }
      if (!mine || mine !== idOf(theirs.content)) return this.keepBoth(path, theirs);
    }
    let base = f.base ?? (f.rev ? null : f.content);
    // A first upload (including a retry) is not a shared ancestor. Treating our
    // own completed task as the base makes an open copy look like an explicit Undo.
    if (!f.rev && mine && base === f.content && theirs.content !== base && /^status:/m.test(f.content)) base = null;
    // A goal started on two devices has no version in common: keep what both wrote. (If the cloud has exactly
    // what we last tried to send, it's our own upload whose answer got lost, and that is the common one.)
    if (!f.rev && isGoalPath(path) && theirs.content !== base) base = null;
    let merged = this.combine(path, base, f.content, theirs.content);
    if (merged === null) {
      // Other files: newer edit wins.
      const theirTime = this.remoteMeta.get(path.toLowerCase())?.serverModified ?? Date.now();
      merged = f.mtime > theirTime ? f.content : theirs.content;
    }
    const { rev } = merged === theirs.content ? theirs : await this.send(path, await this.codec.encode(merged), theirs.rev);
    await this.uploaded(path, f, merged, rev);
    return true;
  }

  /** Another device made a different file with the same name: ours gets a number, theirs keeps the name. */
  private async keepBoth(path: string, theirs: { content: string; rev: string }): Promise<boolean> {
    const taken = new Set((await this.o.files.all()).map((x) => x.path.toLowerCase()));
    const numbered = (n: number) => path.replace(/(\.md\.enc|\.[^./]+)?$/i, (ext) => ` (${n})${ext}`);
    let n = 2;
    while (taken.has(numbered(n).toLowerCase()) || this.remoteMeta.has(numbered(n).toLowerCase())) n++;
    const alt = numbered(n);
    let ours: LocalFile | undefined;
    await this.o.files.modify(path, (now) => {
      ours = now;
      return { path, content: theirs.content, rev: theirs.rev, dirty: false, deleted: false, mtime: Date.now(), base: theirs.content, syncedAt: Date.now() };
    });
    if (!ours || ours.deleted) return true; // deleted meanwhile
    const moved: LocalFile = { ...ours, path: alt, rev: null, base: undefined, dirty: true };
    await this.o.files.put(moved);
    await this.pushUpload(moved);
    return true;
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
      if (merged !== local.content)
        await this.o.files.modify(local.path, (now) => (!now || now.deleted ? undefined : { ...now, content: now.content === local.content ? merged : (this.combine(original, local.content, now.content, merged) ?? now.content), dirty: true, mtime: Date.now() }));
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
