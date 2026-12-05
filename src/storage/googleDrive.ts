// Google Drive v3 as the cloud folder. Everything lives under one "Hacer" folder in My Drive
// (the spec's /MyApp), with sub-folders for projects and one Markdown file per task.
// Drive is ID-based, so this adapter keeps a path ⇄ id map and hydrates it after app restarts.
import { googleAuth } from '../sync/googleAuth';
import { syncLog } from '../sync/syncLog';
import { ConflictError, NotFoundError, StorageAuthError, StorageOfflineError, type ListResult, type RemoteEntry, type StorageAdapter } from './storageAdapter';

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER = 'application/vnd.google-apps.folder';
const ROOT_NAME = 'Hacer';
const FIELDS = 'id,name,mimeType,parents,version,modifiedTime,trashed';

interface DFile {
  id: string;
  name: string;
  mimeType: string;
  parents?: string[];
  version?: string;
  modifiedTime?: string;
  trashed?: boolean;
}

const q = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

async function parseDriveError(res: Response): Promise<{ message: string; reason?: string }> {
  const raw = await res.text().catch(() => '');
  if (!raw) return { message: `HTTP ${res.status}` };
  try {
    const j = JSON.parse(raw) as { error?: { message?: string; status?: string; errors?: { reason?: string; message?: string }[] } };
    const reason = j.error?.errors?.[0]?.reason || j.error?.status;
    const message = j.error?.message || j.error?.errors?.[0]?.message || `HTTP ${res.status}`;
    return { message, reason };
  } catch {
    return { message: raw.slice(0, 240) };
  }
}

export class GoogleDriveAdapter implements StorageAdapter {
  readonly name = 'Google Drive';
  private rootId: string | null = null;
  private hydrated = false;
  private byPath = new Map<string, { id: string; folder: boolean; path: string }>(); // lower path
  private byId = new Map<string, { path: string; folder: boolean }>();

  isConnected(): Promise<boolean> {
    return googleAuth.connected();
  }

  async disconnect(): Promise<void> {
    await googleAuth.signOut();
    this.rootId = null;
    this.hydrated = false;
    this.byPath.clear();
    this.byId.clear();
  }

  private async call(url: string, init: RequestInit = {}, op = 'request', retried = false): Promise<Response> {
    const token = await googleAuth.accessToken();
    let res: Response;
    try {
      res = await fetch(url, { ...init, credentials: 'omit', headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}` } });
    } catch (e) {
      throw new StorageOfflineError(`Network error during Google Drive ${op}`, { detail: e instanceof Error ? e.message : String(e) });
    }
    if (res.status === 401 && !retried) {
      googleAuth.expire();
      return this.call(url, init, op, true);
    }
    if (res.status === 401) {
      const err = await parseDriveError(res);
      throw new StorageAuthError(`Google Drive unauthorized: ${err.message}`, {
        detail: err.reason,
        hint: 'Sign out and reconnect Google Drive.',
      });
    }
    if (res.status === 429) {
      throw new StorageOfflineError('Google Drive rate limit (429); retrying shortly.');
    }
    if (res.status >= 500) {
      const err = await parseDriveError(res);
      throw new StorageOfflineError(`Google Drive server error (${res.status}): ${err.message}`);
    }
    return res;
  }

  private async throwDriveHttpError(res: Response, op: string): Promise<never> {
    const err = await parseDriveError(res);
    const lower = `${err.message} ${err.reason ?? ''}`.toLowerCase();
    if (res.status === 403) {
      if (lower.includes('has not been used') || lower.includes('accessnotconfigured') || lower.includes('disabled')) {
        throw new StorageAuthError('Google Drive API is not enabled in your Google Cloud project.', {
          detail: err.message,
          hint: 'Open Google Cloud Console → APIs & Services → Library, search for "Google Drive API", click Enable, wait a minute, then tap Sync now.',
        });
      }
      if (lower.includes('insufficient') || lower.includes('permission') || lower.includes('scope') || lower.includes('forbidden')) {
        throw new StorageAuthError(`Google Drive permission denied (${op}): ${err.message}`, {
          detail: err.reason,
          hint: 'Sign out and reconnect Google Drive, and accept the Drive file access prompt.',
        });
      }
      if (lower.includes('rate') || lower.includes('quota') || lower.includes('limit')) {
        throw new StorageOfflineError(`Google Drive quota/rate limit: ${err.message}`, { detail: err.reason });
      }
    }
    throw new StorageOfflineError(`Google Drive ${op} failed (${res.status}): ${err.message}`, { detail: err.reason });
  }

  private async json<T>(url: string, init?: RequestInit, op = 'request'): Promise<T> {
    const res = await this.call(url, init, op);
    if (res.status === 404) throw new NotFoundError(url);
    if (!res.ok) await this.throwDriveHttpError(res, op);
    return res.json() as Promise<T>;
  }

  private remember(path: string, id: string, folder: boolean) {
    this.byPath.set(path.toLowerCase(), { id, folder, path });
    this.byId.set(id, { path, folder });
  }

  private forget(id: string) {
    const e = this.byId.get(id);
    if (!e) return;
    this.byId.delete(id);
    this.byPath.delete(e.path.toLowerCase());
  }

  private async root(): Promise<string> {
    if (this.rootId) return this.rootId;
    const found = await this.json<{ files: DFile[] }>(
      `${API}/files?` +
        new URLSearchParams({
          q: `mimeType='${FOLDER}' and 'root' in parents and trashed=false and appProperties has { key='triageRoot' and value='1' }`,
          fields: 'files(id,name)',
          spaces: 'drive',
        }),
      undefined,
      'find root',
    );
    // §9.1: the folder made as "Triage" is renamed in place (same id, nothing moves).
    const old = found.files.find((f) => f.name !== ROOT_NAME);
    if (old && found.files.length === 1) {
      await this.json(`${API}/files/${old.id}?fields=id`, { ...json({ name: ROOT_NAME }), method: 'PATCH' }, 'rename root').catch(() => {});
    }
    if (found.files[0]?.id) {
      this.rootId = found.files[0].id;
    } else {
      syncLog.info('Google Drive', 'root', `Creating "${ROOT_NAME}" folder in My Drive`);
      const created = await this.json<DFile>(
        `${API}/files?fields=id`,
        json({ name: ROOT_NAME, mimeType: FOLDER, parents: ['root'], appProperties: { triageRoot: '1' } }),
        'create root',
      );
      this.rootId = created.id;
    }
    this.remember('', this.rootId, true);
    return this.rootId;
  }

  private async children(folderId: string): Promise<DFile[]> {
    const out: DFile[] = [];
    let pageToken: string | undefined;
    do {
      const r = await this.json<{ files: DFile[]; nextPageToken?: string }>(
        `${API}/files?` +
          new URLSearchParams({
            q: `'${folderId}' in parents and trashed=false`,
            fields: `nextPageToken,files(${FIELDS})`,
            pageSize: '1000',
            ...(pageToken ? { pageToken } : {}),
          }),
        undefined,
        'list children',
      );
      out.push(...r.files);
      pageToken = r.nextPageToken;
    } while (pageToken);
    return out;
  }

  private entry(f: DFile, path: string): RemoteEntry {
    return { path, rev: f.version ?? '', serverModified: f.modifiedTime ? Date.parse(f.modifiedTime) : Date.now() };
  }

  /**
   * Resolves a folder ID that wasn't yet in byId by walking its parent chain up to rootId.
   * Ensures files inside newly created subfolders aren't skipped during incremental changes.
   */
  private async resolveParent(parentId: string, depth = 0): Promise<{ path: string; folder: boolean } | undefined> {
    const existing = this.byId.get(parentId);
    if (existing) return existing;
    if (depth > 8) return undefined;
    const f = await this.json<DFile>(`${API}/files/${parentId}?fields=${FIELDS}`, undefined, 'resolve parent').catch(() => null);
    if (!f || f.trashed || f.mimeType !== FOLDER) return undefined;
    const grandParentId = f.parents?.[0];
    if (!grandParentId) return undefined;
    const grandParent = await this.resolveParent(grandParentId, depth + 1);
    if (!grandParent) return undefined;
    const path = `${grandParent.path}/${f.name}`;
    this.remember(path, f.id, true);
    return { path, folder: true };
  }

  async list(cursor: string | null): Promise<ListResult> {
    const root = await this.root();
    // Critical: after an app restart, byPath/byId are empty in memory even though a cursor was saved
    // in IndexedDB. Hydrate with a full walk first so uploads/downloads/changes resolve every ID!
    if (!cursor || !this.hydrated) {
      if (cursor && !this.hydrated) {
        syncLog.info('Google Drive', 'list', 'Rebuilding Google Drive path index after restart');
      }
      // Take the change token first so nothing that happens during the walk is missed.
      const { startPageToken } = await this.json<{ startPageToken: string }>(`${API}/changes/startPageToken`, undefined, 'startPageToken');
      this.byPath.clear();
      this.byId.clear();
      this.remember('', root, true);
      const out: ListResult = { files: [], deleted: [], folders: [], cursor: startPageToken, reset: true };
      const walk = async (id: string, path: string) => {
        for (const f of await this.children(id)) {
          const p = `${path}/${f.name}`;
          if (f.mimeType === FOLDER) {
            this.remember(p, f.id, true);
            out.folders.push(p);
            await walk(f.id, p);
          } else {
            this.remember(p, f.id, false);
            out.files.push(this.entry(f, p));
          }
        }
      };
      await walk(root, '');
      this.hydrated = true;
      return out;
    }

    const out: ListResult = { files: [], deleted: [], folders: [], cursor, reset: false };
    let token: string | undefined = cursor;
    while (token) {
      let r: { changes: { fileId: string; removed?: boolean; file?: DFile }[]; nextPageToken?: string; newStartPageToken?: string };
      try {
        r = await this.json(
          `${API}/changes?` +
            new URLSearchParams({
              pageToken: token,
              fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FIELDS}))`,
              pageSize: '1000',
              spaces: 'drive',
            }),
          undefined,
          'changes',
        );
      } catch (e) {
        if (e instanceof NotFoundError) {
          syncLog.warn('Google Drive', 'list', 'Change token expired; doing a full folder walk');
          this.hydrated = false;
          return this.list(null);
        }
        throw e;
      }

      // Process removals first, then folders, then files so newly created folders are indexed first.
      const deferred: { fileId: string; file: DFile }[] = [];
      for (const c of r.changes) {
        const known = this.byId.get(c.fileId);
        const f = c.file;
        if (c.removed || !f || f.trashed) {
          if (known && !known.folder) out.deleted.push(known.path.toLowerCase());
          this.forget(c.fileId);
          continue;
        }
        if (f.mimeType === FOLDER) {
          const parent = f.parents?.[0] ? await this.resolveParent(f.parents[0]) : undefined;
          if (!parent) continue;
          const path = `${parent.path}/${f.name}`;
          this.forget(c.fileId);
          this.remember(path, f.id, true);
          out.folders.push(path);
        } else {
          deferred.push({ fileId: c.fileId, file: f });
        }
      }

      for (const { fileId, file: f } of deferred) {
        const known = this.byId.get(fileId);
        const parent = f.parents?.[0] ? await this.resolveParent(f.parents[0]) : undefined;
        if (!parent) {
          // Moved out of our folder tree
          if (known && !known.folder) out.deleted.push(known.path.toLowerCase());
          this.forget(fileId);
          continue;
        }
        const path = `${parent.path}/${f.name}`;
        if (known && known.path.toLowerCase() !== path.toLowerCase() && !known.folder) {
          out.deleted.push(known.path.toLowerCase()); // renamed / moved
        }
        this.forget(fileId);
        this.remember(path, f.id, false);
        out.files.push(this.entry(f, path));
      }

      if (r.newStartPageToken) {
        out.cursor = r.newStartPageToken;
        token = undefined;
      } else {
        token = r.nextPageToken;
      }
    }
    return out;
  }

  private async idFor(path: string): Promise<{ id: string; folder: boolean } | null> {
    if (!this.hydrated) await this.list(null);
    return this.byPath.get(path.toLowerCase()) ?? null;
  }

  private async ensureFolder(path: string): Promise<string> {
    const root = await this.root();
    if (!path || path === '/') return root;
    const existing = this.byPath.get(path.toLowerCase());
    if (existing?.folder) return existing.id;
    const parentPath = path.slice(0, path.lastIndexOf('/'));
    const parentId = await this.ensureFolder(parentPath);
    const name = path.slice(path.lastIndexOf('/') + 1);
    const found = await this.json<{ files: DFile[] }>(
      `${API}/files?` +
        new URLSearchParams({
          q: `name='${q(name)}' and '${parentId}' in parents and mimeType='${FOLDER}' and trashed=false`,
          fields: 'files(id)',
        }),
      undefined,
      `find folder ${path}`,
    );
    const id =
      found.files[0]?.id ??
      (await this.json<DFile>(`${API}/files?fields=id`, json({ name, mimeType: FOLDER, parents: [parentId] }), `create folder ${path}`)).id;
    this.remember(path, id, true);
    return id;
  }

  private async version(id: string): Promise<string> {
    return (await this.json<DFile>(`${API}/files/${id}?fields=version,trashed`, undefined, 'get version')).version ?? '';
  }

  async download(path: string): Promise<{ content: string; rev: string }> {
    const e = await this.idFor(path);
    if (!e || e.folder) throw new NotFoundError(path);
    const res = await this.call(`${API}/files/${e.id}?alt=media`, {}, `download ${path}`);
    if (res.status === 404) throw new NotFoundError(path);
    if (!res.ok) await this.throwDriveHttpError(res, `download ${path}`);
    const content = await res.text();
    return { content, rev: await this.version(e.id) };
  }

  async upload(path: string, content: string, rev: string | null): Promise<{ rev: string }> {
    const existing = await this.idFor(path);
    if (rev === null) {
      if (existing) throw new ConflictError(path);
      const parentId = await this.ensureFolder(path.slice(0, path.lastIndexOf('/')));
      const name = path.slice(path.lastIndexOf('/') + 1);
      // Guard against Drive duplicates if another device created the file before our index saw it.
      const dup = await this.json<{ files: DFile[] }>(
        `${API}/files?` +
          new URLSearchParams({
            q: `name='${q(name)}' and '${parentId}' in parents and mimeType!='${FOLDER}' and trashed=false`,
            fields: 'files(id,version)',
          }),
        undefined,
        `check duplicate ${path}`,
      );
      if (dup.files[0]) {
        this.remember(path, dup.files[0].id, false);
        throw new ConflictError(path);
      }
      const boundary = `triage${crypto.randomUUID()}`;
      const body =
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [parentId], mimeType: name.endsWith('.md') ? 'text/markdown' : 'text/plain' })}\r\n` +
        `--${boundary}\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${content}\r\n--${boundary}--`;
      const f = await this.json<DFile>(
        `${UPLOAD}/files?uploadType=multipart&fields=id,version`,
        { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body },
        `upload ${path}`,
      );
      this.remember(path, f.id, false);
      return { rev: f.version ?? '' };
    }
    if (!existing) throw new ConflictError(path); // deleted remotely
    // Drive has no conditional writes: check the version right before writing.
    if ((await this.version(existing.id)) !== rev) throw new ConflictError(path);
    const f = await this.json<DFile>(
      `${UPLOAD}/files/${existing.id}?uploadType=media&fields=version`,
      { method: 'PATCH', headers: { 'Content-Type': 'text/plain; charset=UTF-8' }, body: content },
      `update ${path}`,
    );
    return { rev: f.version ?? '' };
  }

  async remove(path: string, rev?: string | null): Promise<void> {
    const e = await this.idFor(path);
    if (!e) throw new NotFoundError(path);
    if (rev && (await this.version(e.id)) !== rev) throw new ConflictError(path);
    await this.json(`${API}/files/${e.id}?fields=id`, { ...json({ trashed: true }), method: 'PATCH' }, `delete ${path}`); // to Drive's bin, recoverable
    this.forget(e.id);
  }

  async createFolder(path: string): Promise<void> {
    await this.ensureFolder(path);
  }

  /** Makes the file readable by anyone with the link (used for the calendar feed). */
  async publicLink(path: string): Promise<string> {
    const e = await this.idFor(path);
    if (!e) throw new NotFoundError(path);
    await this.json(`${API}/files/${e.id}/permissions?fields=id`, json({ role: 'reader', type: 'anyone' }), 'share');
    return `https://drive.google.com/uc?export=download&id=${e.id}`;
  }

  /** Drive has no long-poll: check the Changes API every 20 s until the timeout. */
  async waitForChanges(cursor: string, timeoutS: number): Promise<{ changes: boolean }> {
    const end = Date.now() + timeoutS * 1000;
    while (Date.now() < end) {
      await new Promise((r) => setTimeout(r, 20_000));
      const r = await this.json<{ changes: unknown[] }>(
        `${API}/changes?` + new URLSearchParams({ pageToken: cursor, pageSize: '1', fields: 'changes(fileId)', spaces: 'drive' }),
        undefined,
        'poll changes',
      );
      if (r.changes.length) return { changes: true };
    }
    return { changes: false };
  }

  /** Verifies Drive folder access + read/write/delete permissions live. */
  async testConnection(): Promise<{ ok: boolean; message: string; detail?: string }> {
    const probe = `/.hacer_sync_check_${Date.now()}.txt`;
    syncLog.info('Google Drive', 'test', 'Testing Google Drive read & write permissions…');
    try {
      const listing = await this.list(null);
      const uploaded = await this.upload(probe, 'ok', null);
      await this.download(probe);
      await this.remove(probe, uploaded.rev).catch(() => this.remove(probe));
      const msg = `Read + write verified (${listing.files.length} files in My Drive › ${ROOT_NAME}).`;
      syncLog.info('Google Drive', 'test', msg);
      return { ok: true, message: msg };
    } catch (e) {
      const err = syncLog.recordError('Google Drive', 'test', e);
      return { ok: false, message: err.message, detail: err.hint || err.detail };
    }
  }
}

function json(body: unknown): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}
