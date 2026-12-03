// Google Drive v3 as the cloud folder. Everything lives under one "Hacer" folder in My Drive
// (the spec's /MyApp), with sub-folders for projects and one Markdown file per task.
// Drive is ID-based, so this adapter keeps a path ⇄ id map. Change tracking uses the Changes API.
import { googleAuth } from '../sync/googleAuth';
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

export class GoogleDriveAdapter implements StorageAdapter {
  readonly name = 'Google Drive';
  private rootId: string | null = null;
  private byPath = new Map<string, { id: string; folder: boolean; path: string }>(); // lower path
  private byId = new Map<string, { path: string; folder: boolean }>();

  isConnected(): Promise<boolean> {
    return googleAuth.connected();
  }

  async disconnect(): Promise<void> {
    await googleAuth.signOut();
    this.rootId = null;
    this.byPath.clear();
    this.byId.clear();
  }

  private async call(url: string, init: RequestInit = {}, retried = false): Promise<Response> {
    const token = await googleAuth.accessToken();
    let res: Response;
    try {
      res = await fetch(url, { ...init, credentials: 'omit', headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}` } });
    } catch {
      throw new StorageOfflineError('network');
    }
    if (res.status === 401 && !retried) {
      googleAuth.expire();
      return this.call(url, init, true);
    }
    if (res.status === 401) throw new StorageAuthError('unauthorized');
    if (res.status === 429 || res.status >= 500) throw new StorageOfflineError(String(res.status));
    return res;
  }

  private async json<T>(url: string, init?: RequestInit): Promise<T> {
    const res = await this.call(url, init);
    if (res.status === 404) throw new NotFoundError(url);
    if (!res.ok) throw new StorageOfflineError(String(res.status));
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
      `${API}/files?` + new URLSearchParams({ q: `mimeType='${FOLDER}' and 'root' in parents and trashed=false and appProperties has { key='triageRoot' and value='1' }`, fields: 'files(id,name)', spaces: 'drive' }),
    );
    // §9.1: the folder made as "Triage" is renamed in place (same id, nothing moves).
    const old = found.files.find((f) => (f as DFile & { name?: string }).name !== ROOT_NAME);
    if (old && found.files.length === 1) await this.json(`${API}/files/${old.id}?fields=id`, { ...json({ name: ROOT_NAME }), method: 'PATCH' }).catch(() => {});
    this.rootId = found.files[0]?.id ?? (await this.json<DFile>(`${API}/files?fields=id`, json({ name: ROOT_NAME, mimeType: FOLDER, parents: ['root'], appProperties: { triageRoot: '1' } }))).id;
    this.remember('', this.rootId, true);
    return this.rootId;
  }

  private async children(folderId: string): Promise<DFile[]> {
    const out: DFile[] = [];
    let pageToken: string | undefined;
    do {
      const r = await this.json<{ files: DFile[]; nextPageToken?: string }>(
        `${API}/files?` + new URLSearchParams({ q: `'${folderId}' in parents and trashed=false`, fields: `nextPageToken,files(${FIELDS})`, pageSize: '1000', ...(pageToken ? { pageToken } : {}) }),
      );
      out.push(...r.files);
      pageToken = r.nextPageToken;
    } while (pageToken);
    return out;
  }

  private entry(f: DFile, path: string): RemoteEntry {
    return { path, rev: f.version ?? '', serverModified: f.modifiedTime ? Date.parse(f.modifiedTime) : Date.now() };
  }

  async list(cursor: string | null): Promise<ListResult> {
    const root = await this.root();
    if (!cursor) {
      // Take the change token first so nothing that happens during the walk is missed.
      const { startPageToken } = await this.json<{ startPageToken: string }>(`${API}/changes/startPageToken`);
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
      return out;
    }

    const out: ListResult = { files: [], deleted: [], folders: [], cursor, reset: false };
    let token: string | undefined = cursor;
    while (token) {
      const r: { changes: { fileId: string; removed?: boolean; file?: DFile }[]; nextPageToken?: string; newStartPageToken?: string } = await this.json(
        `${API}/changes?` + new URLSearchParams({ pageToken: token, fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FIELDS}))`, pageSize: '1000', spaces: 'drive' }),
      );
      for (const c of r.changes) {
        const known = this.byId.get(c.fileId);
        const f = c.file;
        if (c.removed || !f || f.trashed) {
          if (known && !known.folder) out.deleted.push(known.path.toLowerCase());
          this.forget(c.fileId);
          continue;
        }
        const parent = f.parents?.[0] ? this.byId.get(f.parents[0]) : undefined;
        if (!parent) continue; // outside our folder tree
        const path = `${parent.path}/${f.name}`;
        if (known && known.path !== path && !known.folder) out.deleted.push(known.path.toLowerCase()); // renamed / moved
        this.forget(c.fileId);
        this.remember(path, f.id, f.mimeType === FOLDER);
        if (f.mimeType === FOLDER) out.folders.push(path);
        else out.files.push(this.entry(f, path));
      }
      if (r.newStartPageToken) {
        out.cursor = r.newStartPageToken;
        token = undefined;
      } else token = r.nextPageToken;
    }
    return out;
  }

  private async idFor(path: string): Promise<{ id: string; folder: boolean } | null> {
    await this.root();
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
    const found = await this.json<{ files: DFile[] }>(`${API}/files?` + new URLSearchParams({ q: `name='${q(name)}' and '${parentId}' in parents and mimeType='${FOLDER}' and trashed=false`, fields: 'files(id)' }));
    const id = found.files[0]?.id ?? (await this.json<DFile>(`${API}/files?fields=id`, json({ name, mimeType: FOLDER, parents: [parentId] }))).id;
    this.remember(path, id, true);
    return id;
  }

  private async version(id: string): Promise<string> {
    return (await this.json<DFile>(`${API}/files/${id}?fields=version,trashed`)).version ?? '';
  }

  async download(path: string): Promise<{ content: string; rev: string }> {
    const e = await this.idFor(path);
    if (!e || e.folder) throw new NotFoundError(path);
    const res = await this.call(`${API}/files/${e.id}?alt=media`);
    if (res.status === 404) throw new NotFoundError(path);
    if (!res.ok) throw new StorageOfflineError(String(res.status));
    const content = await res.text();
    return { content, rev: await this.version(e.id) };
  }

  async upload(path: string, content: string, rev: string | null): Promise<{ rev: string }> {
    const existing = await this.idFor(path);
    if (rev === null) {
      if (existing) throw new ConflictError(path);
      const parentId = await this.ensureFolder(path.slice(0, path.lastIndexOf('/')));
      const name = path.slice(path.lastIndexOf('/') + 1);
      const boundary = `triage${crypto.randomUUID()}`;
      const body =
        `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [parentId], mimeType: name.endsWith('.md') ? 'text/markdown' : 'text/plain' })}\r\n` +
        `--${boundary}\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${content}\r\n--${boundary}--`;
      const f = await this.json<DFile>(`${UPLOAD}/files?uploadType=multipart&fields=id,version`, { method: 'POST', headers: { 'Content-Type': `multipart/related; boundary=${boundary}` }, body });
      this.remember(path, f.id, false);
      return { rev: f.version ?? '' };
    }
    if (!existing) throw new ConflictError(path); // deleted remotely
    // Drive has no conditional writes: check the version right before writing.
    if ((await this.version(existing.id)) !== rev) throw new ConflictError(path);
    const f = await this.json<DFile>(`${UPLOAD}/files/${existing.id}?uploadType=media&fields=version`, { method: 'PATCH', headers: { 'Content-Type': 'text/plain; charset=UTF-8' }, body: content });
    return { rev: f.version ?? '' };
  }

  async remove(path: string, rev?: string | null): Promise<void> {
    const e = await this.idFor(path);
    if (!e) throw new NotFoundError(path);
    if (rev && (await this.version(e.id)) !== rev) throw new ConflictError(path);
    await this.json(`${API}/files/${e.id}?fields=id`, { ...json({ trashed: true }), method: 'PATCH' }); // to Drive's bin, recoverable
    this.forget(e.id);
  }

  async createFolder(path: string): Promise<void> {
    await this.ensureFolder(path);
  }

  /** Makes the file readable by anyone with the link (used for the calendar feed). */
  async publicLink(path: string): Promise<string> {
    const e = await this.idFor(path);
    if (!e) throw new NotFoundError(path);
    await this.json(`${API}/files/${e.id}/permissions?fields=id`, json({ role: 'reader', type: 'anyone' }));
    return `https://drive.google.com/uc?export=download&id=${e.id}`;
  }

  /** Drive has no long-poll: check the Changes API every 20 s until the timeout. */
  async waitForChanges(cursor: string, timeoutS: number): Promise<{ changes: boolean }> {
    const end = Date.now() + timeoutS * 1000;
    while (Date.now() < end) {
      await new Promise((r) => setTimeout(r, 20_000));
      const r = await this.json<{ changes: unknown[] }>(`${API}/changes?` + new URLSearchParams({ pageToken: cursor, pageSize: '1', fields: 'changes(fileId)', spaces: 'drive' }));
      if (r.changes.length) return { changes: true };
    }
    return { changes: false };
  }
}

function json(body: unknown): RequestInit {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}
