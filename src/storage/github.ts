// GitHub as a sync drive: your tasks as Markdown in a (private) repository, every sync a commit.
// Uses GitHub's REST API (works in the browser; no git binary, no server of ours). Auth is a
// fine-grained personal access token with "Contents: read and write" on that one repository.
import { secrets } from '../adapters/secrets';
import { platform } from '../adapters/platform';
import { ConflictError, NotFoundError, StorageAuthError, StorageOfflineError, type ListResult, type RemoteEntry, type StorageAdapter } from './storageAdapter';

export const SECRET_GITHUB = 'github_token';
const API = 'https://api.github.com';
const LS_TOKEN = 'hacer.githubToken';
const LS_REPO = 'hacer.githubRepo';

export interface GitHubRepo {
  owner: string;
  name: string;
  branch: string;
}

export async function githubToken(): Promise<string | null> {
  if (platform === 'web') return localStorage.getItem(LS_TOKEN);
  return secrets.get(SECRET_GITHUB).catch(() => null);
}

export async function setGithubToken(t: string | null): Promise<void> {
  if (platform === 'web') return t ? localStorage.setItem(LS_TOKEN, t) : localStorage.removeItem(LS_TOKEN);
  if (t) await secrets.set(SECRET_GITHUB, t);
  else await secrets.remove(SECRET_GITHUB);
}

export function githubRepo(): GitHubRepo | null {
  try {
    const r = JSON.parse(localStorage.getItem(LS_REPO) ?? 'null') as GitHubRepo | null;
    return r?.owner && r.name ? { ...r, branch: r.branch || 'main' } : null;
  } catch {
    return null;
  }
}

export function setGithubRepo(r: GitHubRepo | null): void {
  if (r) localStorage.setItem(LS_REPO, JSON.stringify(r));
  else localStorage.removeItem(LS_REPO);
}

/** "owner/name", "https://github.com/owner/name(.git)" → parts. */
export function parseRepo(s: string): { owner: string; name: string } | null {
  const m = /(?:github\.com[/:])?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(s.trim());
  return m ? { owner: m[1], name: m[2] } : null;
}

const enc = (path: string) => path.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');

function toB64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromB64(b64: string): string {
  const bin = atob(b64.replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(out);
}

async function call<T>(path: string, init: RequestInit = {}, token?: string | null): Promise<{ status: number; body: T }> {
  const t = token ?? (await githubToken());
  if (!t) throw new StorageAuthError('Not signed in to GitHub');
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, {
      ...init,
      headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${t}`, 'X-GitHub-Api-Version': '2022-11-28', ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers ?? {}) },
    });
  } catch {
    throw new StorageOfflineError('GitHub unreachable');
  }
  if (res.status === 401) throw new StorageAuthError('GitHub rejected the token');
  if (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0') throw new StorageOfflineError('GitHub rate limit; try again later');
  const body = (res.status === 204 ? null : await res.json().catch(() => null)) as T;
  return { status: res.status, body };
}

/** For the settings page: who the token belongs to, and whether it can write to the repo. */
export async function checkGithub(token: string, repo: { owner: string; name: string }): Promise<{ ok: boolean; message: string; branch?: string }> {
  try {
    const r = await call<{ permissions?: { push?: boolean }; default_branch?: string; message?: string }>(`/repos/${repo.owner}/${repo.name}`, {}, token);
    if (r.status === 404) return { ok: false, message: 'Repository not found, or the token can’t see it.' };
    if (r.status !== 200) return { ok: false, message: r.body?.message ?? `GitHub said ${r.status}` };
    if (r.body.permissions && !r.body.permissions.push) return { ok: false, message: 'The token can read this repository but not write to it.' };
    return { ok: true, message: 'Connected', branch: r.body.default_branch ?? 'main' };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'Couldn’t reach GitHub' };
  }
}

/** Make a private repository for Hacer under the token's account. */
export async function createGithubRepo(token: string, name: string): Promise<{ owner: string; name: string } | string> {
  const r = await call<{ name?: string; owner?: { login: string }; message?: string; errors?: { message: string }[] }>('/user/repos', { method: 'POST', body: JSON.stringify({ name, private: true, auto_init: true, description: 'My Hacer tasks (Markdown)' }) }, token);
  if (r.status === 201 && r.body.owner && r.body.name) return { owner: r.body.owner.login, name: r.body.name };
  return r.body?.errors?.[0]?.message ?? r.body?.message ?? `GitHub said ${r.status}`;
}

type Tree = { tree: { path: string; type: 'blob' | 'tree'; sha: string }[]; truncated: boolean };
type Compare = { status: string; files?: { filename: string; status: string; sha: string; previous_filename?: string }[]; commits?: unknown[] };

export class GitHubAdapter implements StorageAdapter {
  readonly name = 'GitHub';

  private repo(): GitHubRepo {
    const r = githubRepo();
    if (!r) throw new StorageAuthError('No repository chosen');
    return r;
  }

  private base(): string {
    const r = this.repo();
    return `/repos/${r.owner}/${r.name}`;
  }

  async isConnected(): Promise<boolean> {
    return !!githubRepo() && !!(await githubToken());
  }

  private async head(): Promise<{ sha: string; time: number } | null> {
    const r = await call<{ object?: { sha: string } }>(`${this.base()}/git/ref/heads/${encodeURIComponent(this.repo().branch)}`);
    if (r.status === 404 || r.status === 409) return null; // empty repository
    if (r.status !== 200 || !r.body.object) throw new StorageOfflineError(`GitHub said ${r.status}`);
    const c = await call<{ committer?: { date: string }; tree?: { sha: string } }>(`${this.base()}/git/commits/${r.body.object.sha}`);
    return { sha: r.body.object.sha, time: Date.parse(c.body?.committer?.date ?? '') || Date.now() };
  }

  async list(cursor: string | null): Promise<ListResult> {
    const head = await this.head();
    if (!head) return { files: [], deleted: [], folders: [], cursor: 'empty', reset: true };
    if (cursor && cursor === head.sha) return { files: [], deleted: [], folders: [], cursor, reset: false };
    if (cursor && cursor !== 'empty') {
      const c = await call<Compare>(`${this.base()}/compare/${cursor}...${head.sha}`);
      // Fall back to a full listing if history was rewritten, or the change set is too big to list.
      if (c.status === 200 && c.body.status !== 'diverged' && c.body.status !== 'behind' && (c.body.files?.length ?? 0) < 300) {
        const files: RemoteEntry[] = [];
        const deleted: string[] = [];
        for (const f of c.body.files ?? []) {
          if (f.status === 'removed') deleted.push(`/${f.filename}`.toLowerCase());
          else {
            if (f.status === 'renamed' && f.previous_filename) deleted.push(`/${f.previous_filename}`.toLowerCase());
            files.push({ path: `/${f.filename}`, rev: f.sha, serverModified: head.time });
          }
        }
        return { files, deleted, folders: [], cursor: head.sha, reset: false };
      }
    }
    const commit = await call<{ tree: { sha: string } }>(`${this.base()}/git/commits/${head.sha}`);
    const tree = await call<Tree>(`${this.base()}/git/trees/${commit.body.tree.sha}?recursive=1`);
    return {
      files: tree.body.tree.filter((e) => e.type === 'blob').map((e) => ({ path: `/${e.path}`, rev: e.sha, serverModified: head.time })),
      deleted: [],
      folders: tree.body.tree.filter((e) => e.type === 'tree').map((e) => `/${e.path}`),
      cursor: head.sha,
      reset: true,
    };
  }

  async download(path: string): Promise<{ content: string; rev: string }> {
    const r = await call<{ content?: string; sha: string; encoding?: string }>(`${this.base()}/contents/${enc(path)}?ref=${encodeURIComponent(this.repo().branch)}`);
    if (r.status === 404) throw new NotFoundError(path);
    if (r.status !== 200) throw new StorageOfflineError(`GitHub said ${r.status}`);
    let content = r.body.content ?? '';
    if (!content && r.body.sha) {
      // Over 1 MB: the contents API leaves it out; fetch the blob.
      const b = await call<{ content: string }>(`${this.base()}/git/blobs/${r.body.sha}`);
      content = b.body.content;
    }
    return { content: fromB64(content), rev: r.body.sha };
  }

  async upload(path: string, content: string, rev: string | null): Promise<{ rev: string }> {
    const name = path.split('/').pop() ?? path;
    const r = await call<{ content?: { sha: string }; message?: string }>(`${this.base()}/contents/${enc(path)}`, {
      method: 'PUT',
      body: JSON.stringify({ message: `${rev ? 'Update' : 'Add'} ${name}`, content: toB64(content), branch: this.repo().branch, ...(rev ? { sha: rev } : {}) }),
    });
    if (r.status === 409 || r.status === 422) throw new ConflictError(path); // sha mismatch / already exists
    if (r.status !== 200 && r.status !== 201) throw new StorageOfflineError(r.body?.message ?? `GitHub said ${r.status}`);
    return { rev: r.body.content!.sha };
  }

  async remove(path: string, rev?: string | null): Promise<void> {
    let sha = rev ?? null;
    if (!sha) sha = (await this.download(path)).rev;
    const name = path.split('/').pop() ?? path;
    const r = await call<{ message?: string }>(`${this.base()}/contents/${enc(path)}`, { method: 'DELETE', body: JSON.stringify({ message: `Delete ${name}`, sha, branch: this.repo().branch }) });
    if (r.status === 404) throw new NotFoundError(path);
    if (r.status === 409 || r.status === 422) throw new ConflictError(path);
    if (r.status !== 200) throw new StorageOfflineError(r.body?.message ?? `GitHub said ${r.status}`);
  }

  async createFolder(): Promise<void> {
    // Git has no empty folders; they appear with their first file.
  }

  /** No push channel without a server: check the branch head every minute while the app is open. */
  async waitForChanges(cursor: string, timeoutS: number): Promise<{ changes: boolean; backoffS?: number }> {
    await new Promise((r) => setTimeout(r, Math.min(timeoutS, 60) * 1000));
    const head = await this.head().catch(() => null);
    return { changes: !!head && head.sha !== cursor };
  }

  async disconnect(): Promise<void> {
    await setGithubToken(null);
  }
}
