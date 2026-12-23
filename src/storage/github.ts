// GitHub as a sync drive: your tasks as Markdown in a (private) repository, every sync a commit.
// Uses GitHub's REST API (works in the browser; no git binary, no server of ours). Auth is a
// fine-grained personal access token with "Contents: Read and write" on that repository (or a classic PAT with "repo").
import { secrets } from '../adapters/secrets';
import { platform } from '../adapters/platform';
import { syncLog } from '../sync/syncLog';
import { ConflictError, NotFoundError, StorageAuthError, StorageOfflineError, type ListResult, type RemoteEntry, type StorageAdapter } from './storageAdapter';

export const SECRET_GITHUB = 'github_token';
const API = 'https://api.github.com';
const LS_TOKEN = 'hacer.githubToken';
const LS_REPO = 'hacer.githubRepo';

const PERM_HINT =
  'For a fine-grained token: give it access to this repository with "Contents: Read and write". For a classic token: tick the "repo" scope.';

export interface GitHubRepo {
  owner: string;
  name: string;
  branch: string;
}

export async function githubToken(): Promise<string | null> {
  if (platform === 'web') return typeof localStorage !== 'undefined' ? localStorage.getItem(LS_TOKEN) : null;
  return secrets.get(SECRET_GITHUB).catch(() => null);
}

export async function setGithubToken(t: string | null): Promise<void> {
  if (platform === 'web') {
    if (typeof localStorage === 'undefined') return;
    return t ? localStorage.setItem(LS_TOKEN, t) : localStorage.removeItem(LS_TOKEN);
  }
  if (t) await secrets.set(SECRET_GITHUB, t);
  else await secrets.remove(SECRET_GITHUB);
}

export function githubRepo(): GitHubRepo | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const r = JSON.parse(localStorage.getItem(LS_REPO) ?? 'null') as GitHubRepo | null;
    return r?.owner && r.name ? { ...r, branch: r.branch || 'main' } : null;
  } catch {
    return null;
  }
}

export function setGithubRepo(r: GitHubRepo | null): void {
  if (typeof localStorage === 'undefined') return;
  if (r) localStorage.setItem(LS_REPO, JSON.stringify(r));
  else localStorage.removeItem(LS_REPO);
}

/** "owner/name", "https://github.com/owner/name(.git)" → parts. */
export function parseRepo(s: string): { owner: string; name: string } | null {
  const m = /(?:github\.com[/:])?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(s.trim());
  return m ? { owner: m[1], name: m[2] } : null;
}

/** Extracts a bare repository name from either "owner/name" or just "name". */
export function parseRepoName(s: string): string {
  const full = parseRepo(s);
  if (full) return full.name;
  const bare = s.trim().replace(/[^a-zA-Z0-9._-]/g, '-').replace(/^-+|-+$/g, '');
  return bare || 'hacer-tasks';
}

const enc = (path: string) => path.replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');

function toB64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromB64(b64: string): string {
  const cleaned = b64.replace(/\s+/g, '');
  if (!cleaned) return '';
  const bin = atob(cleaned);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(out);
}

interface CallResult<T> {
  status: number;
  body: T;
  headers: Headers;
}

function bodyMessage(body: unknown, status: number): string {
  if (body && typeof body === 'object') {
    const b = body as { message?: string; errors?: { message?: string }[] };
    const extra = b.errors?.map((e) => e.message).filter(Boolean).join('; ');
    if (b.message && extra) return `${b.message} (${extra})`;
    if (b.message) return b.message;
  }
  return `GitHub HTTP ${status}`;
}

function isRateLimit(status: number, headers: Headers, msg: string): boolean {
  if (status === 429) return true;
  if (status !== 403) return false;
  return headers.get('x-ratelimit-remaining') === '0' || /rate limit|abuse detection/i.test(msg);
}

async function call<T>(path: string, init: RequestInit = {}, token?: string | null, attempt = 0): Promise<CallResult<T>> {
  const t = token ?? (await githubToken());
  if (!t) throw new StorageAuthError('Not signed in to GitHub.');
  let res: Response;
  try {
    res = await fetch(`${API}${path}`, {
      // GitHub lets browsers reuse answers for a minute; sync needs what's there now.
      cache: 'no-store',
      ...init,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${t}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init.headers ?? {}),
      },
    });
  } catch (e) {
    throw new StorageOfflineError('GitHub unreachable (network error)', { detail: e instanceof Error ? e.message : String(e) });
  }
  const body = (res.status === 204 ? null : await res.json().catch(() => null)) as T;
  const msg = bodyMessage(body, res.status);

  if (res.status === 401) {
    throw new StorageAuthError(`GitHub rejected the token: ${msg}`, {
      detail: msg,
      hint: 'Check that the token was pasted completely and has not expired or been revoked.',
    });
  }
  if (isRateLimit(res.status, res.headers, msg)) {
    const retryAfter = Number(res.headers.get('retry-after') ?? '0');
    // Brief automatic backoff on secondary rate limits during multi-file syncs.
    if (attempt < 1 && retryAfter > 0 && retryAfter <= 5) {
      syncLog.warn('GitHub', 'rate-limit', `Secondary rate limit on ${path}; waiting ${retryAfter}s and retrying`);
      await new Promise((r) => setTimeout(r, retryAfter * 1000));
      return call<T>(path, init, token, attempt + 1);
    }
    throw new StorageOfflineError(`GitHub rate limit (${res.status}): ${msg}`, {
      detail: retryAfter ? `Retry after ${retryAfter}s` : msg,
      hint: 'Wait a minute and tap Sync now. Choosing a less frequent sync interval helps avoid GitHub rate limits.',
    });
  }
  return { status: res.status, body, headers: res.headers };
}

/** For the settings page: checks token validity, repo access, write scopes and empty status. */
export async function checkGithub(token: string, repo: { owner: string; name: string }): Promise<{ ok: boolean; message: string; branch?: string; empty?: boolean }> {
  syncLog.info('GitHub', 'check', `Checking access to ${repo.owner}/${repo.name}…`);
  try {
    const r = await call<{ permissions?: { push?: boolean }; default_branch?: string; private?: boolean; size?: number; message?: string }>(`/repos/${repo.owner}/${repo.name}`, {}, token);
    if (r.status === 404) {
      const msg = `Repository ${repo.owner}/${repo.name} was not found, or this token doesn't have access to it.`;
      syncLog.error('GitHub', 'check', msg, PERM_HINT);
      return { ok: false, message: `${msg} ${PERM_HINT}` };
    }
    if (r.status === 403) {
      const msg = `GitHub denied access (${bodyMessage(r.body, r.status)}). ${PERM_HINT}`;
      syncLog.error('GitHub', 'check', msg);
      return { ok: false, message: msg };
    }
    if (r.status !== 200) {
      const msg = bodyMessage(r.body, r.status);
      syncLog.error('GitHub', 'check', msg);
      return { ok: false, message: msg };
    }
    // For classic PATs, verify the `repo` scope is present for private repos (or `public_repo` for public).
    const oauthScopes = r.headers.get('x-oauth-scopes');
    if (oauthScopes !== null) {
      const list = oauthScopes.split(',').map((s) => s.trim()).filter(Boolean);
      const needs = r.body.private ? 'repo' : null;
      if (needs && !list.includes('repo')) {
        const msg = `This classic GitHub token has scopes "${oauthScopes || 'none'}" and is missing the "repo" scope needed to write to a private repository.`;
        syncLog.error('GitHub', 'check', msg);
        return { ok: false, message: msg };
      }
      if (!r.body.private && !list.includes('repo') && !list.includes('public_repo')) {
        const msg = `This classic GitHub token has scopes "${oauthScopes || 'none'}" and is missing "repo" or "public_repo" write scope.`;
        syncLog.error('GitHub', 'check', msg);
        return { ok: false, message: msg };
      }
    }
    if (r.body.permissions && !r.body.permissions.push) {
      const msg = 'The token can read this repository but cannot write to it.';
      syncLog.error('GitHub', 'check', msg, PERM_HINT);
      return { ok: false, message: `${msg} ${PERM_HINT}` };
    }
    const branch = r.body.default_branch || 'main';
    const empty = r.body.size === 0;
    syncLog.info('GitHub', 'check', `Verified ${repo.owner}/${repo.name} (branch=${branch}${empty ? ', empty repo' : ''})`);
    return { ok: true, message: empty ? `Connected to empty repo (${branch}). First sync will create the initial commit.` : `Connected (${branch})`, branch, empty };
  } catch (e) {
    const err = syncLog.recordError('GitHub', 'check', e);
    return { ok: false, message: err.hint ? `${err.message} ${err.hint}` : err.message };
  }
}

/** Make a private repository for Hacer under the token's account. */
export async function createGithubRepo(token: string, rawName: string): Promise<{ owner: string; name: string } | string> {
  const name = parseRepoName(rawName);
  syncLog.info('GitHub', 'create-repo', `Creating private repository "${name}"…`);
  try {
    const r = await call<{ name?: string; owner?: { login: string }; message?: string; errors?: { message: string }[] }>(
      '/user/repos',
      { method: 'POST', body: JSON.stringify({ name, private: true, auto_init: true, description: 'My Hacer tasks (Markdown)' }) },
      token,
    );
    if (r.status === 201 && r.body.owner && r.body.name) {
      syncLog.info('GitHub', 'create-repo', `Created ${r.body.owner.login}/${r.body.name}`);
      return { owner: r.body.owner.login, name: r.body.name };
    }
    const msg = bodyMessage(r.body, r.status);
    syncLog.error('GitHub', 'create-repo', `Failed to create repo (${r.status}): ${msg}`);
    if (r.status === 403) {
      return `${msg}. Creating a repository requires "Administration: Read and write" (or create an empty repo on GitHub yourself and paste its owner/name above).`;
    }
    return msg;
  } catch (e) {
    const err = syncLog.recordError('GitHub', 'create-repo', e);
    return err.message;
  }
}

type Tree = { tree?: { path: string; type: 'blob' | 'tree'; sha: string }[]; truncated?: boolean; message?: string };
type Compare = { status?: string; files?: { filename: string; status: string; sha: string; previous_filename?: string }[]; commits?: unknown[]; message?: string };
type ContentWriteResp = {
  content?: { sha: string };
  commit?: { sha?: string; parents?: { sha?: string }[] };
  message?: string;
};

function isConflict422(msg: string): boolean {
  return /\bsha\b|does not match|wasn't supplied|already exists|is at .+ but expected/i.test(msg);
}

export class GitHubAdapter implements StorageAdapter {
  readonly name = 'GitHub';
  private repoEmpty = false;
  private lastHeadSha: string | null = null;
  /** False once another device's commit has landed between ours: we haven't seen everything up to our last one. */
  private seenAll = true;

  private repo(): GitHubRepo {
    const r = githubRepo();
    if (!r) throw new StorageAuthError('No GitHub repository chosen.');
    return r;
  }

  private base(): string {
    const r = this.repo();
    return `/repos/${r.owner}/${r.name}`;
  }

  async isConnected(): Promise<boolean> {
    return !!githubRepo() && !!(await githubToken());
  }

  currentCursor(): string | null {
    // Comparing from an older commit only shows the net change: a file we've uploaded since and someone else
    // has deleted wouldn't be mentioned at all. No cursor = look at everything once.
    return this.seenAll ? this.lastHeadSha : null;
  }

  private advanceHeadFromCommit(commit?: { sha?: string; parents?: { sha?: string }[] }) {
    if (!commit?.sha) return;
    const parentSha = commit.parents?.[0]?.sha;
    if (this.lastHeadSha === 'empty' || !parentSha || parentSha === this.lastHeadSha) {
      this.lastHeadSha = commit.sha;
    } else this.seenAll = false;
  }

  private async head(): Promise<{ sha: string; time: number } | null> {
    const r = await call<{ object?: { sha: string }; message?: string }>(`${this.base()}/git/ref/heads/${encodeURIComponent(this.repo().branch)}`);
    if (r.status === 404 || r.status === 409) {
      this.repoEmpty = true;
      return null; // empty repository or branch not created yet
    }
    if (r.status === 403) {
      throw new StorageAuthError(`GitHub denied reading branch "${this.repo().branch}": ${bodyMessage(r.body, r.status)}`, { hint: PERM_HINT });
    }
    if (r.status !== 200 || !r.body?.object) {
      throw new StorageOfflineError(`GitHub ref lookup failed (${r.status}): ${bodyMessage(r.body, r.status)}`);
    }
    this.repoEmpty = false;
    const c = await call<{ committer?: { date: string }; tree?: { sha: string } }>(`${this.base()}/git/commits/${r.body.object.sha}`);
    return { sha: r.body.object.sha, time: Date.parse(c.body?.committer?.date ?? '') || Date.now() };
  }

  async list(cursor: string | null): Promise<ListResult> {
    const head = await this.head();
    this.seenAll = true;
    if (!head) {
      this.lastHeadSha = 'empty';
      return { files: [], deleted: [], folders: [], cursor: 'empty', reset: true };
    }
    this.lastHeadSha = head.sha;
    if (cursor && cursor === head.sha) return { files: [], deleted: [], folders: [], cursor, reset: false };
    if (cursor && cursor !== 'empty') {
      const c = await call<Compare>(`${this.base()}/compare/${cursor}...${head.sha}`);
      // Fall back to a full listing if history was rewritten, or the change set is too big to list.
      if (c.status === 200 && c.body && c.body.status !== 'diverged' && c.body.status !== 'behind' && (c.body.files?.length ?? 0) < 300) {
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
      if (c.status !== 200) {
        syncLog.warn('GitHub', 'list', `Compare ${cursor.slice(0, 7)}...${head.sha.slice(0, 7)} returned ${c.status}; falling back to full tree`);
      }
    }
    const commit = await call<{ tree?: { sha: string }; message?: string }>(`${this.base()}/git/commits/${head.sha}`);
    if (commit.status !== 200 || !commit.body?.tree?.sha) {
      throw new StorageOfflineError(`GitHub commit lookup failed (${commit.status}): ${bodyMessage(commit.body, commit.status)}`);
    }
    const tree = await call<Tree>(`${this.base()}/git/trees/${commit.body.tree.sha}?recursive=1`);
    if (tree.status !== 200 || !Array.isArray(tree.body?.tree)) {
      throw new StorageOfflineError(`GitHub tree lookup failed (${tree.status}): ${bodyMessage(tree.body, tree.status)}`);
    }
    if (tree.body.truncated) {
      syncLog.warn('GitHub', 'list', 'GitHub returned a truncated file tree (very large repository)');
    }
    return {
      files: tree.body.tree.filter((e) => e.type === 'blob').map((e) => ({ path: `/${e.path}`, rev: e.sha, serverModified: head.time })),
      deleted: [],
      folders: tree.body.tree.filter((e) => e.type === 'tree').map((e) => `/${e.path}`),
      cursor: head.sha,
      reset: true,
    };
  }

  async download(path: string): Promise<{ content: string; rev: string }> {
    const r = await call<{ content?: string; sha: string; size?: number; encoding?: string; message?: string }>(
      `${this.base()}/contents/${enc(path)}?ref=${encodeURIComponent(this.repo().branch)}`,
    );
    if (r.status === 404) throw new NotFoundError(path);
    if (r.status === 403) {
      throw new StorageAuthError(`GitHub denied reading ${path}: ${bodyMessage(r.body, r.status)}`, { hint: PERM_HINT });
    }
    if (r.status !== 200 || !r.body) {
      throw new StorageOfflineError(`GitHub download ${path} failed (${r.status}): ${bodyMessage(r.body, r.status)}`);
    }
    let content = r.body.content ?? '';
    if (!content && r.body.sha && (r.body.size ?? 1) > 0) {
      // Over 1 MB: the contents API leaves content out; fetch the blob directly.
      const b = await call<{ content?: string; message?: string }>(`${this.base()}/git/blobs/${r.body.sha}`);
      if (b.status !== 200) throw new StorageOfflineError(`GitHub blob fetch failed (${b.status}): ${bodyMessage(b.body, b.status)}`);
      content = b.body?.content ?? '';
    }
    return { content: fromB64(content), rev: r.body.sha };
  }

  async upload(path: string, content: string, rev: string | null): Promise<{ rev: string }> {
    const name = path.split('/').pop() ?? path;
    const put = (includeBranch: boolean) =>
      call<ContentWriteResp>(`${this.base()}/contents/${enc(path)}`, {
        method: 'PUT',
        body: JSON.stringify({
          message: `${rev ? 'Update' : 'Add'} ${name}`,
          content: toB64(content),
          ...(includeBranch ? { branch: this.repo().branch } : {}),
          ...(rev ? { sha: rev } : {}),
        }),
      });

    // On a brand-new empty repo (no commits/branches yet), passing `branch` causes GitHub 404 "Branch main not found".
    let r = await put(!this.repoEmpty);
    if (r.status === 404 && !this.repoEmpty && /branch|not found|empty/i.test(bodyMessage(r.body, r.status))) {
      syncLog.warn('GitHub', 'upload', `Branch "${this.repo().branch}" not found on ${path}; retrying without branch (empty repo bootstrap)`);
      r = await put(false);
    }

    const msg = bodyMessage(r.body, r.status);
    if (r.status === 409) throw new ConflictError(path);
    if (r.status === 422) {
      if (isConflict422(msg)) throw new ConflictError(path);
      throw new StorageOfflineError(`GitHub rejected upload of ${path} (422): ${msg}`, { detail: msg });
    }
    if (r.status === 403) {
      throw new StorageAuthError(`GitHub denied writing ${path}: ${msg}`, { detail: msg, hint: PERM_HINT });
    }
    if (r.status === 404) {
      throw new StorageAuthError(`GitHub returned 404 writing ${path}: ${msg}`, { detail: msg, hint: PERM_HINT });
    }
    if (r.status !== 200 && r.status !== 201) {
      throw new StorageOfflineError(`GitHub upload ${path} failed (${r.status}): ${msg}`, { detail: msg });
    }

    if (this.repoEmpty) {
      this.repoEmpty = false;
      // Sync stored branch name with whatever default branch GitHub initialized.
      const info = await call<{ default_branch?: string }>(this.base()).catch(() => null);
      if (info?.status === 200 && info.body?.default_branch && info.body.default_branch !== this.repo().branch) {
        const cur = this.repo();
        setGithubRepo({ ...cur, branch: info.body.default_branch });
        syncLog.info('GitHub', 'upload', `Initialized empty repo on branch "${info.body.default_branch}"`);
      }
    }
    this.advanceHeadFromCommit(r.body?.commit);
    return { rev: r.body.content!.sha };
  }

  async remove(path: string, rev?: string | null): Promise<void> {
    let sha = rev ?? null;
    if (!sha) sha = (await this.download(path)).rev;
    const name = path.split('/').pop() ?? path;
    const r = await call<ContentWriteResp>(`${this.base()}/contents/${enc(path)}`, {
      method: 'DELETE',
      body: JSON.stringify({ message: `Delete ${name}`, sha, branch: this.repo().branch }),
    });
    const msg = bodyMessage(r.body, r.status);
    if (r.status === 404) throw new NotFoundError(path);
    if (r.status === 409) throw new ConflictError(path);
    if (r.status === 422) {
      if (isConflict422(msg)) throw new ConflictError(path);
      throw new StorageOfflineError(`GitHub rejected delete of ${path} (422): ${msg}`, { detail: msg });
    }
    if (r.status === 403) {
      throw new StorageAuthError(`GitHub denied deleting ${path}: ${msg}`, { detail: msg, hint: PERM_HINT });
    }
    if (r.status !== 200) throw new StorageOfflineError(`GitHub delete ${path} failed (${r.status}): ${msg}`, { detail: msg });
    this.advanceHeadFromCommit(r.body?.commit);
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
    this.lastHeadSha = null;
    this.repoEmpty = false;
    syncLog.info('GitHub', 'auth', 'Signed out of GitHub.');
  }

  /** Actively verifies read + write + delete permissions on the connected GitHub repository. */
  async testConnection(): Promise<{ ok: boolean; message: string; detail?: string }> {
    const r = this.repo();
    const probe = `/.hacer_sync_check_${Date.now()}.txt`;
    syncLog.info('GitHub', 'test', `Testing read + write on ${r.owner}/${r.name} (${r.branch})…`);
    try {
      const listing = await this.list(null);
      const uploaded = await this.upload(probe, 'ok', null);
      await this.download(probe);
      await this.remove(probe, uploaded.rev);
      const msg = `Read + write verified on ${r.owner}/${r.name}@${this.repo().branch} (${listing.files.length} files).`;
      syncLog.info('GitHub', 'test', msg);
      return { ok: true, message: msg };
    } catch (e) {
      const err = syncLog.recordError('GitHub', 'test', e);
      return { ok: false, message: err.message, detail: err.hint || err.detail };
    }
  }
}
