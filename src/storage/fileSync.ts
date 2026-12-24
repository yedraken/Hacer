// Basic Backup & Active File/Folder Sync: zero accounts, zero OAuth, zero API keys.
// Works in two modes:
//   1. Active sync to a linked `.hacer.json` backup file or a plain Markdown folder
//      (put it inside OneDrive, Google Drive Desktop, Dropbox, Syncthing, iCloud, or local storage).
//   2. One-click Download Backup (.hacer.json / .zip) and Upload & Merge-Sync on any device.
import { platform } from '../adapters/platform';
import {
  buildBackup,
  contentRev,
  emptyBackup,
  isHistoryPath,
  isJournalPath,
  merge3,
  mergeJournals,
  mergeLogs,
  normalizeSyncPath,
  parseBackup,
  serializeBackup,
  unzip,
  type HacerBackup,
} from '../core';
import { localDb } from './db';
import type { FileStore, LocalFile } from './repo';
import { ConflictError, NotFoundError, StorageAuthError, StorageOfflineError, type ListResult, type RemoteEntry, type StorageAdapter } from './storageAdapter';
import { syncLog } from '../sync/syncLog';

const LS_CONFIG = 'hacer.fileSync.v1';
const KV_WEB_HANDLE = 'file_sync_web_handle';

export interface FileSyncConfig {
  mode: 'file' | 'folder';
  backend: 'tauri' | 'android' | 'web';
  label: string;
  /** Windows/Tauri filesystem path or Android SAF content:// URI. */
  target?: string;
}

// Minimal File System Access API types (not in standard TS lib without @types/wicg-file-system-access).
interface FsWritable {
  write(data: string | Uint8Array): Promise<void>;
  close(): Promise<void>;
}
interface FsHandle {
  kind: 'file' | 'directory';
  name: string;
  queryPermission?(opts: { mode: 'read' | 'readwrite' }): Promise<'granted' | 'denied' | 'prompt'>;
  requestPermission?(opts: { mode: 'read' | 'readwrite' }): Promise<'granted' | 'denied' | 'prompt'>;
}
interface FsFileHandle extends FsHandle {
  kind: 'file';
  getFile(): Promise<File>;
  createWritable(): Promise<FsWritable>;
}
interface FsDirHandle extends FsHandle {
  kind: 'directory';
  entries(): AsyncIterableIterator<[string, FsHandle]>;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<FsFileHandle>;
  getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<FsDirHandle>;
  removeEntry(name: string): Promise<void>;
}

interface FsWindow extends Window {
  showOpenFilePicker?: (opts?: unknown) => Promise<FsFileHandle[]>;
  showSaveFilePicker?: (opts?: unknown) => Promise<FsFileHandle>;
  showDirectoryPicker?: (opts?: unknown) => Promise<FsDirHandle>;
}

export function fileSyncConfig(): FileSyncConfig | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(LS_CONFIG);
    if (!raw) return null;
    const c = JSON.parse(raw) as FileSyncConfig;
    return c?.mode && c?.backend && c?.label ? c : null;
  } catch {
    return null;
  }
}

export function setFileSyncConfig(c: FileSyncConfig | null): void {
  if (typeof localStorage === 'undefined') return;
  if (c) localStorage.setItem(LS_CONFIG, JSON.stringify(c));
  else localStorage.removeItem(LS_CONFIG);
}

export function supportsWebFilePicker(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as FsWindow;
  return typeof w.showSaveFilePicker === 'function' && typeof w.showOpenFilePicker === 'function';
}

export function supportsWebFolderPicker(): boolean {
  if (typeof window === 'undefined') return false;
  return typeof (window as FsWindow).showDirectoryPicker === 'function';
}

let cachedWebHandle: FsHandle | null = null;

async function getWebHandle(): Promise<FsHandle | null> {
  if (cachedWebHandle) return cachedWebHandle;
  const stored = await localDb.kv.get<FsHandle>(KV_WEB_HANDLE).catch(() => undefined);
  cachedWebHandle = stored ?? null;
  return cachedWebHandle;
}

async function setWebHandle(h: FsHandle | null): Promise<void> {
  cachedWebHandle = h;
  if (h) await localDb.kv.set(KV_WEB_HANDLE, h).catch(() => {});
  else await localDb.kv.del(KV_WEB_HANDLE).catch(() => {});
}

async function ensureWebPerm(h: FsHandle, interactive: boolean): Promise<boolean> {
  if (!h.queryPermission) return true;
  const cur = await h.queryPermission({ mode: 'readwrite' });
  if (cur === 'granted') return true;
  if (!interactive || !h.requestPermission) return false;
  return (await h.requestPermission({ mode: 'readwrite' })) === 'granted';
}

export async function fileSyncNeedsWebPermission(): Promise<boolean> {
  const cfg = fileSyncConfig();
  if (!cfg || cfg.backend !== 'web') return false;
  const h = await getWebHandle();
  if (!h) return false;
  return !(await ensureWebPerm(h, false));
}

export async function resumeWebFileSyncPermission(): Promise<boolean> {
  const h = await getWebHandle();
  if (!h) return false;
  const ok = await ensureWebPerm(h, true);
  if (ok) syncLog.info('Backup File', 'auth', `Resumed read+write access to "${h.name}"`);
  return ok;
}

// ---------- Linking helpers per platform ----------

export async function tauriSyncSuggestions(): Promise<[string, string][]> {
  if (platform !== 'tauri') return [];
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<[string, string][]>('local_sync_suggestions').catch(() => []);
}

export async function linkTauriTarget(mode: 'file' | 'folder', rawPath: string): Promise<FileSyncConfig> {
  let target = rawPath.trim().replace(/^"(.*)"$/, '$1');
  if (!target) throw new Error('Enter a file or folder path.');
  const { invoke } = await import('@tauri-apps/api/core');
  if (mode === 'file') {
    // A folder means the sync file inside it (hacer-sync.hacer.json).
    target = await invoke<string>('local_sync_resolve_file', { path: target }).catch(() => target);
    const existing = await invoke<string | null>('local_sync_read_file', { path: target });
    if (existing && existing.trim()) {
      parseBackup(existing); // validate format before linking
    } else {
      await invoke('local_sync_write_file', { path: target, content: serializeBackup(emptyBackup()) });
    }
  } else {
    await invoke('local_sync_list_dir', { dir: target });
  }
  const label = target.split(/[\\/]/).filter(Boolean).pop() || target;
  const cfg: FileSyncConfig = { mode, backend: 'tauri', label, target };
  setFileSyncConfig(cfg);
  syncLog.info('Backup File', 'connect', `Linked desktop ${mode}: ${target}`);
  return cfg;
}

export async function linkAndroidFile(createNew: boolean): Promise<FileSyncConfig> {
  const { TriageNative } = await import('../adapters/nativePlugin');
  const picked = createNew
    ? await TriageNative.createSyncFile({ name: 'hacer-sync.hacer.json' })
    : await TriageNative.pickSyncFile();
  if (createNew) {
    await TriageNative.writeSyncFile({ uri: picked.uri, content: serializeBackup(emptyBackup()) });
  } else {
    const { content } = await TriageNative.readSyncFile({ uri: picked.uri });
    if (content.trim()) parseBackup(content);
  }
  const cfg: FileSyncConfig = { mode: 'file', backend: 'android', label: picked.name, target: picked.uri };
  setFileSyncConfig(cfg);
  syncLog.info('Backup File', 'connect', `Linked Android sync file: ${picked.name}`);
  return cfg;
}

export async function linkWebFile(createNew: boolean): Promise<FileSyncConfig> {
  const w = window as FsWindow;
  const pickerOpts = {
    suggestedName: 'hacer-sync.hacer.json',
    types: [{ description: 'Hacer Sync Backup', accept: { 'application/json': ['.json', '.hacer.json'] } }],
  };
  let handle: FsFileHandle;
  if (createNew) {
    if (!w.showSaveFilePicker) throw new Error('This browser does not support active file linking. Use Download / Upload Backup below.');
    handle = await w.showSaveFilePicker(pickerOpts);
  } else {
    if (!w.showOpenFilePicker) throw new Error('This browser does not support active file linking. Use Download / Upload Backup below.');
    const list = await w.showOpenFilePicker(pickerOpts);
    handle = list[0];
  }
  if (!(await ensureWebPerm(handle, true))) throw new Error('Read/write permission was not granted for that file.');
  if (createNew) {
    const wr = await handle.createWritable();
    await wr.write(serializeBackup(emptyBackup()));
    await wr.close();
  } else {
    const text = await (await handle.getFile()).text();
    if (text.trim()) parseBackup(text);
  }
  await setWebHandle(handle);
  const cfg: FileSyncConfig = { mode: 'file', backend: 'web', label: handle.name };
  setFileSyncConfig(cfg);
  syncLog.info('Backup File', 'connect', `Linked browser sync file: ${handle.name}`);
  return cfg;
}

export async function linkWebFolder(): Promise<FileSyncConfig> {
  const w = window as FsWindow;
  if (!w.showDirectoryPicker) throw new Error('This browser does not support folder linking. Use Download / Upload Backup below.');
  const handle = await w.showDirectoryPicker({ mode: 'readwrite' });
  if (!(await ensureWebPerm(handle, true))) throw new Error('Read/write permission was not granted for that folder.');
  await setWebHandle(handle);
  const cfg: FileSyncConfig = { mode: 'folder', backend: 'web', label: handle.name };
  setFileSyncConfig(cfg);
  syncLog.info('Backup File', 'connect', `Linked browser sync folder: ${handle.name}`);
  return cfg;
}

// ---------- Single-file transport abstraction (also used in unit tests) ----------

export interface SingleFileTransport {
  read(): Promise<string | null>;
  write(content: string): Promise<void>;
  stat?(): Promise<number | null>;
}

/**
 * StorageAdapter backed by a single `.hacer.json` file (either via Tauri fs, Android SAF,
 * browser File System Access API, or an injectable transport for tests).
 */
export class SingleFileSyncAdapter implements StorageAdapter {
  readonly name = 'Backup File';

  constructor(private transport: SingleFileTransport, private onDisconnect?: () => Promise<void>) {}

  async isConnected(): Promise<boolean> {
    return true;
  }

  /** What's in the file. Not its save time: two saves can share one, and ours can hide someone else's. */
  private stampOf(b: HacerBackup): string {
    return contentRev(Object.entries(b.files).map(([k, f]) => `${k}:${f.rev}`).sort().join('\n'));
  }

  private async load(): Promise<HacerBackup> {
    const raw = await this.transport.read();
    if (!raw || !raw.trim()) return emptyBackup();
    return parseBackup(raw);
  }

  private async save(b: HacerBackup): Promise<void> {
    b.updatedAt = Date.now();
    await this.transport.write(serializeBackup(b));
  }

  /** Always everything: it's one local file, and "same as last time" can hide a change made and undone in between. */
  async list(): Promise<ListResult> {
    const b = await this.load();
    const stamp = this.stampOf(b);
    const files: RemoteEntry[] = Object.values(b.files).map((f) => ({
      path: f.path,
      rev: f.rev,
      serverModified: f.serverModified,
    }));
    const folderSet = new Set<string>();
    for (const f of files) {
      const parts = f.path.split('/').filter(Boolean);
      for (let i = 1; i < parts.length; i++) folderSet.add('/' + parts.slice(0, i).join('/'));
    }
    return {
      files,
      deleted: [],
      folders: [...folderSet],
      cursor: stamp,
      reset: true,
      deletions: new Set(Object.keys(b.deleted)),
    };
  }

  async download(path: string): Promise<{ content: string; rev: string }> {
    const b = await this.load();
    const e = b.files[normalizeSyncPath(path).toLowerCase()];
    if (!e) throw new NotFoundError(path);
    return { content: e.content, rev: e.rev };
  }

  async upload(path: string, content: string, rev: string | null): Promise<{ rev: string }> {
    const norm = normalizeSyncPath(path);
    const key = norm.toLowerCase();
    const b = await this.load();
    const existing = b.files[key];
    if (rev === null && existing) throw new ConflictError(path);
    if (rev !== null && (!existing || existing.rev !== rev)) throw new ConflictError(path);
    const nextRev = contentRev(content);
    b.files[key] = { path: norm, content, rev: nextRev, serverModified: Date.now() };
    delete b.deleted[key];
    await this.save(b);
    return { rev: nextRev };
  }

  async remove(path: string, rev?: string | null): Promise<void> {
    const key = normalizeSyncPath(path).toLowerCase();
    const b = await this.load();
    const existing = b.files[key];
    if (!existing) throw new NotFoundError(path);
    if (rev && existing.rev !== rev) throw new ConflictError(path);
    delete b.files[key];
    b.deleted[key] = Date.now();
    await this.save(b);
  }

  async createFolder(): Promise<void> {
    // Folders are derived from file paths in .hacer.json.
  }

  async waitForChanges(cursor: string, timeoutS: number): Promise<{ changes: boolean }> {
    const end = Date.now() + Math.min(timeoutS, 30) * 1000;
    let seen: number | null = null;
    while (Date.now() < end) {
      await new Promise((r) => setTimeout(r, 5_000));
      try {
        if (this.transport.stat) {
          const mtime = await this.transport.stat();
          if (mtime && mtime === seen) continue; // not saved since we last read it
          seen = mtime;
        }
        if (this.stampOf(await this.load()) !== cursor) return { changes: true };
      } catch {
        return { changes: false };
      }
    }
    return { changes: false };
  }

  async disconnect(): Promise<void> {
    await this.onDisconnect?.();
  }

  async testConnection(): Promise<{ ok: boolean; message: string; detail?: string }> {
    syncLog.info('Backup File', 'test', 'Testing active backup file read & write…');
    try {
      const b = await this.load();
      await this.save(b);
      const count = Object.keys(b.files).length;
      const msg = `Read + write verified (${count} files in backup).`;
      syncLog.info('Backup File', 'test', msg);
      return { ok: true, message: msg };
    } catch (e) {
      const err = syncLog.recordError('Backup File', 'test', e);
      return { ok: false, message: err.message, detail: err.hint || err.detail };
    }
  }
}

// ---------- Folder helpers for Web File System Access API ----------

async function webWalkDir(dir: FsDirHandle, prefix: string, files: RemoteEntry[], folders: string[]): Promise<void> {
  for await (const [name, handle] of dir.entries()) {
    if (name === '.git' || name === '.DS_Store' || name === 'desktop.ini' || name === 'Thumbs.db') continue;
    const p = `${prefix}/${name}`;
    if (handle.kind === 'directory') {
      folders.push(p);
      await webWalkDir(handle as FsDirHandle, p, files, folders);
    } else {
      const f = await (handle as FsFileHandle).getFile();
      const text = await f.text();
      files.push({ path: p, rev: contentRev(text), serverModified: f.lastModified || Date.now() });
    }
  }
}

async function webResolveParent(root: FsDirHandle, path: string, create: boolean): Promise<{ dir: FsDirHandle; name: string } | null> {
  const parts = normalizeSyncPath(path).split('/').filter(Boolean);
  const name = parts.pop();
  if (!name) return null;
  let cur = root;
  for (const seg of parts) {
    try {
      cur = await cur.getDirectoryHandle(seg, { create });
    } catch {
      return null;
    }
  }
  return { dir: cur, name };
}

// ---------- Unified FileSyncAdapter (dispatches to linked file or folder across Tauri/Android/Web) ----------

export class FileSyncAdapter implements StorageAdapter {
  readonly name = 'Backup File';
  private lastCursor: string | null = null;

  private requireConfig(): FileSyncConfig {
    const c = fileSyncConfig();
    if (!c) {
      throw new StorageAuthError('No backup file or sync folder linked yet.', {
        hint: 'Link a .hacer.json file or local sync folder in Settings → Sync → Backup / File.',
      });
    }
    return c;
  }

  async isConnected(): Promise<boolean> {
    const c = fileSyncConfig();
    if (!c) return false;
    if (c.backend === 'web') {
      const h = await getWebHandle();
      if (!h) return false;
      return ensureWebPerm(h, false);
    }
    return !!c.target;
  }

  currentCursor(): string | null {
    return this.lastCursor;
  }

  private async webHandleChecked(): Promise<FsHandle> {
    const h = await getWebHandle();
    if (!h) {
      throw new StorageAuthError('Browser lost reference to the linked sync file.', {
        hint: 'Click "Link existing file" or "Create sync file" again to reconnect.',
      });
    }
    if (!(await ensureWebPerm(h, false))) {
      throw new StorageAuthError(`Browser needs permission to access "${h.name}" again.`, {
        hint: 'Click "Resume file access" in Settings → Sync to grant read/write access.',
      });
    }
    return h;
  }

  private singleFileAdapter(c: FileSyncConfig): SingleFileSyncAdapter {
    const transport: SingleFileTransport = {
      read: async () => {
        if (c.backend === 'tauri') {
          const { invoke } = await import('@tauri-apps/api/core');
          return invoke<string | null>('local_sync_read_file', { path: c.target });
        }
        if (c.backend === 'android') {
          const { TriageNative } = await import('../adapters/nativePlugin');
          return (await TriageNative.readSyncFile({ uri: c.target! })).content;
        }
        const h = (await this.webHandleChecked()) as FsFileHandle;
        return (await h.getFile()).text();
      },
      write: async (content: string) => {
        if (c.backend === 'tauri') {
          const { invoke } = await import('@tauri-apps/api/core');
          await invoke('local_sync_write_file', { path: c.target, content });
          return;
        }
        if (c.backend === 'android') {
          const { TriageNative } = await import('../adapters/nativePlugin');
          await TriageNative.writeSyncFile({ uri: c.target!, content });
          return;
        }
        const h = (await this.webHandleChecked()) as FsFileHandle;
        const wr = await h.createWritable();
        await wr.write(content);
        await wr.close();
      },
      stat:
        c.backend === 'tauri'
          ? async () => {
              const { invoke } = await import('@tauri-apps/api/core');
              return invoke<number | null>('local_sync_stat', { path: c.target });
            }
          : undefined,
    };
    return new SingleFileSyncAdapter(transport);
  }

  async list(): Promise<ListResult> {
    const c = this.requireConfig();
    if (c.mode === 'file') {
      const a = this.singleFileAdapter(c);
      const r = await a.list();
      this.lastCursor = r.cursor;
      return r;
    }
    // Folder mode
    const files: RemoteEntry[] = [];
    const folders: string[] = [];
    if (c.backend === 'tauri') {
      const { invoke } = await import('@tauri-apps/api/core');
      const entries = await invoke<{ path: string; folder: boolean; modified_ms: number }[]>('local_sync_list_dir', { dir: c.target });
      for (const e of entries) {
        if (e.folder) folders.push(e.path);
        else {
          const content = (await invoke<string | null>('local_sync_read_in_dir', { dir: c.target, rel: e.path })) ?? '';
          files.push({ path: e.path, rev: contentRev(content), serverModified: e.modified_ms || Date.now() });
        }
      }
    } else {
      const root = (await this.webHandleChecked()) as FsDirHandle;
      await webWalkDir(root, '', files, folders);
    }
    const sig = contentRev(files.map((f) => `${f.path.toLowerCase()}:${f.rev}`).sort().join('\n'));
    this.lastCursor = sig;
    return { files, deleted: [], folders, cursor: sig, reset: true };
  }

  async download(path: string): Promise<{ content: string; rev: string }> {
    const c = this.requireConfig();
    if (c.mode === 'file') return this.singleFileAdapter(c).download(path);
    if (c.backend === 'tauri') {
      const { invoke } = await import('@tauri-apps/api/core');
      const content = await invoke<string | null>('local_sync_read_in_dir', { dir: c.target, rel: path });
      if (content === null) throw new NotFoundError(path);
      return { content, rev: contentRev(content) };
    }
    const root = (await this.webHandleChecked()) as FsDirHandle;
    const loc = await webResolveParent(root, path, false);
    if (!loc) throw new NotFoundError(path);
    try {
      const fh = await loc.dir.getFileHandle(loc.name);
      const content = await (await fh.getFile()).text();
      return { content, rev: contentRev(content) };
    } catch {
      throw new NotFoundError(path);
    }
  }

  async upload(path: string, content: string, rev: string | null): Promise<{ rev: string }> {
    const c = this.requireConfig();
    if (c.mode === 'file') {
      const a = this.singleFileAdapter(c);
      return a.upload(path, content, rev);
    }
    // Folder mode: check current rev for safe conflict detection
    const cur = await this.download(path).catch((e) => (e instanceof NotFoundError ? null : Promise.reject(e)));
    if (rev === null && cur) throw new ConflictError(path);
    if (rev !== null && (!cur || cur.rev !== rev)) throw new ConflictError(path);
    if (c.backend === 'tauri') {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('local_sync_write_in_dir', { dir: c.target, rel: path, content });
    } else {
      const root = (await this.webHandleChecked()) as FsDirHandle;
      const loc = await webResolveParent(root, path, true);
      if (!loc) throw new StorageOfflineError(`Could not create folder for ${path}`);
      const fh = await loc.dir.getFileHandle(loc.name, { create: true });
      const wr = await fh.createWritable();
      await wr.write(content);
      await wr.close();
    }
    return { rev: contentRev(content) };
  }

  async remove(path: string, rev?: string | null): Promise<void> {
    const c = this.requireConfig();
    if (c.mode === 'file') {
      const a = this.singleFileAdapter(c);
      await a.remove(path, rev);
      return;
    }
    const cur = await this.download(path);
    if (rev && cur.rev !== rev) throw new ConflictError(path);
    if (c.backend === 'tauri') {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('local_sync_delete_in_dir', { dir: c.target, rel: path });
    } else {
      const root = (await this.webHandleChecked()) as FsDirHandle;
      const loc = await webResolveParent(root, path, false);
      if (!loc) throw new NotFoundError(path);
      await loc.dir.removeEntry(loc.name).catch(() => {
        throw new NotFoundError(path);
      });
    }
  }

  async createFolder(path: string): Promise<void> {
    const c = this.requireConfig();
    if (c.mode === 'file') return;
    if (c.backend === 'tauri') {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('local_sync_mkdir_in_dir', { dir: c.target, rel: path });
    } else {
      const root = (await this.webHandleChecked()) as FsDirHandle;
      await webResolveParent(root, `${path}/_placeholder`, true);
    }
  }

  async waitForChanges(cursor: string, timeoutS: number): Promise<{ changes: boolean }> {
    const c = this.requireConfig();
    if (c.mode === 'file') return this.singleFileAdapter(c).waitForChanges(cursor, timeoutS);
    await new Promise((r) => setTimeout(r, Math.min(timeoutS, 15) * 1000));
    const listing = await this.list().catch(() => null);
    return { changes: !!listing && listing.cursor !== cursor };
  }

  async disconnect(): Promise<void> {
    setFileSyncConfig(null);
    await setWebHandle(null);
    this.lastCursor = null;
    syncLog.info('Backup File', 'auth', 'Unlinked active backup file / folder.');
  }

  async testConnection(): Promise<{ ok: boolean; message: string; detail?: string }> {
    const c = this.requireConfig();
    if (c.mode === 'file') return this.singleFileAdapter(c).testConnection();
    const probe = `/.hacer_sync_check_${Date.now()}.txt`;
    syncLog.info('Backup File', 'test', `Testing read + write in folder "${c.label}"…`);
    try {
      const listing = await this.list();
      const uploaded = await this.upload(probe, 'ok', null);
      await this.download(probe);
      await this.remove(probe, uploaded.rev);
      const msg = `Read + write verified in "${c.label}" (${listing.files.length} files).`;
      syncLog.info('Backup File', 'test', msg);
      return { ok: true, message: msg };
    } catch (e) {
      const err = syncLog.recordError('Backup File', 'test', e);
      return { ok: false, message: err.message, detail: err.hint || err.detail };
    }
  }
}

// ---------- Manual one-click Backup Export & Upload-Merge (works on EVERY platform/browser) ----------

export async function downloadBackupJson(filesStore: FileStore = localDb.files): Promise<{ name: string; count: number }> {
  const all = (await filesStore.all()).filter((f) => !f.deleted);
  const backup = buildBackup(all);
  const json = serializeBackup(backup);
  const date = new Date().toISOString().slice(0, 10);
  const name = `Hacer-backup-${date}.hacer.json`;
  if (platform === 'capacitor') {
    const { TriageNative } = await import('../adapters/nativePlugin');
    await TriageNative.shareFile({ name, mime: 'application/json', content: json });
  } else {
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  syncLog.info('Backup File', 'export', `Exported backup "${name}" (${all.length} files)`);
  return { name, count: all.length };
}

export interface BackupMergeStats {
  added: number;
  updated: number;
  merged: number;
  unchanged: number;
  removed: number;
  /** Older in the backup than here, so left alone. */
  kept: number;
}

/**
 * Reads an uploaded `.hacer.json` or `.zip` backup and syncs it into the local store.
 * - `mode: 'merge'` merges tasks field-by-field so nothing is lost on either device; copies older than yours are skipped.
 * - `mode: 'replace'` restores the device to match the backup exactly.
 */
export async function syncUploadedBackup(
  input: { name: string; bytes?: Uint8Array; text?: string },
  filesStore: FileStore = localDb.files,
  mode: 'merge' | 'replace' = 'merge',
): Promise<BackupMergeStats> {
  syncLog.info('Backup File', 'import', `Reading uploaded backup "${input.name}" (mode=${mode})`);
  let incoming: { path: string; content: string; serverModified: number }[];
  const isZip = input.name.toLowerCase().endsWith('.zip') || (input.bytes && input.bytes[0] === 0x50 && input.bytes[1] === 0x4b);
  if (isZip) {
    const bytes = input.bytes ?? new TextEncoder().encode(input.text ?? '');
    const entries = await unzip(bytes);
    incoming = entries.map((e) => ({ path: normalizeSyncPath(e.name), content: e.content, serverModified: e.mtime ?? 0 }));
  } else {
    const text = input.text ?? new TextDecoder().decode(input.bytes ?? new Uint8Array());
    const parsed = parseBackup(text);
    incoming = Object.values(parsed.files).map((f) => ({ path: f.path, content: f.content, serverModified: f.serverModified }));
  }

  const local = await filesStore.all();
  const byLower = new Map<string, LocalFile>(local.filter((f) => !f.deleted).map((f) => [f.path.toLowerCase(), f]));
  const seen = new Set<string>();
  const stats: BackupMergeStats = { added: 0, updated: 0, merged: 0, unchanged: 0, removed: 0, kept: 0 };

  for (const inc of incoming) {
    const key = inc.path.toLowerCase();
    seen.add(key);
    const cur = byLower.get(key);
    if (!cur) {
      await filesStore.put({ path: inc.path, content: inc.content, rev: null, dirty: true, deleted: false, mtime: inc.serverModified || Date.now(), base: inc.content });
      stats.added++;
      continue;
    }
    if (cur.content === inc.content) {
      stats.unchanged++;
      continue;
    }
    if (mode === 'replace') {
      await filesStore.put({ ...cur, path: inc.path, content: inc.content, dirty: true, deleted: false, mtime: Date.now() });
      stats.updated++;
      continue;
    }
    // Smart merge
    if (isJournalPath(inc.path)) {
      const merged = mergeJournals(cur.content, inc.content);
      await filesStore.put({ ...cur, content: merged, dirty: true, deleted: false, mtime: Date.now() });
      stats.merged++;
    } else if (isHistoryPath(inc.path)) {
      const merged = mergeLogs(cur.content, inc.content);
      await filesStore.put({ ...cur, content: merged, dirty: true, deleted: false, mtime: Date.now() });
      stats.merged++;
    } else if (inc.path.toLowerCase().endsWith('.md') && !cur.dirty && inc.serverModified + 2000 < cur.mtime) {
      // The backup's copy is from before the version already synced here, so what differs is what you've
      // changed since. Merging would read that as the backup's edits and roll them back.
      stats.kept++;
    } else if (inc.path.toLowerCase().endsWith('.md')) {
      const merged = merge3(cur.base ?? null, cur.content, inc.content);
      await filesStore.put({ ...cur, content: merged, dirty: true, deleted: false, mtime: Date.now() });
      stats.merged++;
    } else if (inc.serverModified >= cur.mtime) {
      await filesStore.put({ ...cur, content: inc.content, dirty: true, deleted: false, mtime: inc.serverModified });
      stats.updated++;
    } else {
      stats.unchanged++;
    }
  }

  if (mode === 'replace') {
    for (const [key, cur] of byLower) {
      if (!seen.has(key)) {
        await filesStore.put({ ...cur, deleted: true, dirty: false, mtime: Date.now() });
        stats.removed++;
      }
    }
  }

  syncLog.info(
    'Backup File',
    'import',
    `Backup ${mode} complete: +${stats.added} added, ${stats.updated} updated, ${stats.merged} merged, ${stats.unchanged} unchanged${stats.removed ? `, -${stats.removed} removed` : ''}`,
  );
  return stats;
}
