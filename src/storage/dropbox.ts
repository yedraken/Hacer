// Dropbox HTTP API v2, App Folder access, PKCE (no client secret ships).
// The app folder (Dropbox shows it as /Apps/<app name>/) is the app root, i.e. "/MyApp" in the spec.
import { dropboxAppKey } from '../config';
import { platform } from '../adapters/platform';
import { SECRET_DROPBOX, secrets } from '../adapters/secrets';
import { ConflictError, NotFoundError, StorageAuthError, StorageOfflineError, type ListResult, type RemoteEntry, type StorageAdapter } from './storageAdapter';

interface Tokens {
  access_token: string;
  refresh_token: string;
  expires_at: number;
}

const API = 'https://api.dropboxapi.com/2';
const CONTENT = 'https://content.dropboxapi.com/2';
const NOTIFY = 'https://notify.dropboxapi.com/2';

// Web: tokens in memory only (same rule as API keys). Native: OS keystore.
let memTokens: Tokens | null = null;
async function loadTokens(): Promise<Tokens | null> {
  if (memTokens || platform === 'web') return memTokens;
  const raw = await secrets.get(SECRET_DROPBOX).catch(() => null);
  memTokens = raw ? (JSON.parse(raw) as Tokens) : null;
  return memTokens;
}
async function saveTokens(t: Tokens | null): Promise<void> {
  memTokens = t;
  if (platform === 'web') return;
  if (t) await secrets.set(SECRET_DROPBOX, JSON.stringify(t));
  else await secrets.remove(SECRET_DROPBOX);
}

// ---------- PKCE ----------

function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  arr.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function createPkce(): Promise<{ verifier: string; challenge: string }> {
  const raw = new Uint8Array(48);
  crypto.getRandomValues(raw);
  const verifier = b64url(raw);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: b64url(digest) };
}

/** No redirect (null): Dropbox shows a code to paste back into the app. Works on every device. */
export function authorizeUrl(challenge: string, redirectUri: string | null, state: string): string {
  const p = new URLSearchParams({
    client_id: dropboxAppKey(),
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    token_access_type: 'offline',
    ...(redirectUri ? { redirect_uri: redirectUri, state } : {}),
  });
  return `https://www.dropbox.com/oauth2/authorize?${p}`;
}

async function tokenRequest(body: Record<string, string>): Promise<{ access_token: string; refresh_token?: string; expires_at: number }> {
  const res = await fetch('https://api.dropboxapi.com/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: dropboxAppKey(), ...body }),
    credentials: 'omit',
  });
  if (!res.ok) throw new StorageAuthError(`token ${res.status}`);
  const j = await res.json();
  return { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + (j.expires_in - 60) * 1000 };
}

export async function exchangeCode(code: string, verifier: string, redirectUri: string | null): Promise<void> {
  const t = await tokenRequest({ code: code.trim(), grant_type: 'authorization_code', code_verifier: verifier, ...(redirectUri ? { redirect_uri: redirectUri } : {}) });
  await saveTokens({ access_token: t.access_token, refresh_token: t.refresh_token ?? '', expires_at: t.expires_at });
}

// ---------- Adapter ----------

const json = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export class DropboxAdapter implements StorageAdapter {
  readonly name = 'Dropbox';

  async isConnected(): Promise<boolean> {
    return (await loadTokens()) !== null;
  }

  async disconnect(): Promise<void> {
    const t = await loadTokens();
    if (t) fetch(`${API}/auth/token/revoke`, { method: 'POST', headers: { Authorization: `Bearer ${t.access_token}` } }).catch(() => {});
    await saveTokens(null);
  }

  private async accessToken(): Promise<string> {
    const t = await loadTokens();
    if (!t) throw new StorageAuthError('not connected');
    if (Date.now() < t.expires_at) return t.access_token;
    const fresh = await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh_token });
    await saveTokens({ access_token: fresh.access_token, refresh_token: t.refresh_token, expires_at: fresh.expires_at });
    return fresh.access_token;
  }

  private async call(url: string, init: RequestInit, retried = false): Promise<Response> {
    const token = await this.accessToken();
    let res: Response;
    try {
      res = await fetch(url, { ...init, credentials: 'omit', headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}` } });
    } catch {
      throw new StorageOfflineError('network');
    }
    if (res.status === 401 && !retried && memTokens) {
      memTokens.expires_at = 0;
      return this.call(url, init, true);
    }
    if (res.status === 401) throw new StorageAuthError('unauthorized');
    if (res.status === 429 || res.status >= 500) throw new StorageOfflineError(String(res.status));
    return res;
  }

  async list(cursor: string | null): Promise<ListResult> {
    const out: ListResult = { files: [], deleted: [], folders: [], cursor: '', reset: cursor === null };
    let res = cursor
      ? await this.call(`${API}/files/list_folder/continue`, json({ cursor }))
      : await this.call(`${API}/files/list_folder`, json({ path: '', recursive: true, include_deleted: false }));
    if (cursor && res.status === 409) return this.list(null); // cursor expired → full listing
    if (!res.ok) throw new StorageOfflineError(`list ${res.status}`);
    for (;;) {
      const body = await res.json();
      for (const e of body.entries) {
        if (e['.tag'] === 'file') out.files.push({ path: e.path_display, rev: e.rev, serverModified: Date.parse(e.server_modified) });
        else if (e['.tag'] === 'folder') out.folders.push(e.path_display);
        else if (e['.tag'] === 'deleted') out.deleted.push(String(e.path_lower));
      }
      out.cursor = body.cursor;
      if (!body.has_more) break;
      res = await this.call(`${API}/files/list_folder/continue`, json({ cursor: body.cursor }));
      if (!res.ok) throw new StorageOfflineError(`list ${res.status}`);
    }
    return out;
  }

  async download(path: string): Promise<{ content: string; rev: string }> {
    const res = await this.call(`${CONTENT}/files/download`, { method: 'POST', headers: { 'Dropbox-API-Arg': apiArg({ path }) } });
    if (res.status === 409) throw new NotFoundError(path);
    if (!res.ok) throw new StorageOfflineError(`download ${res.status}`);
    const meta = JSON.parse(res.headers.get('dropbox-api-result') ?? '{}') as { rev?: string };
    return { content: await res.text(), rev: meta.rev ?? '' };
  }

  async upload(path: string, content: string, rev: string | null): Promise<{ rev: string }> {
    const mode = rev ? { '.tag': 'update', update: rev } : { '.tag': 'add' };
    const res = await this.call(`${CONTENT}/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': apiArg({ path, mode, autorename: false, mute: true, strict_conflict: true }) },
      body: new TextEncoder().encode(content),
    });
    if (res.status === 409) throw new ConflictError(path);
    if (!res.ok) throw new StorageOfflineError(`upload ${res.status}`);
    const j = (await res.json()) as RemoteEntry & { rev: string };
    return { rev: j.rev };
  }

  async remove(path: string, rev?: string | null): Promise<void> {
    const res = await this.call(`${API}/files/delete_v2`, json(rev ? { path, parent_rev: rev } : { path }));
    if (res.status === 409) {
      const err = await res.json().catch(() => ({}));
      if (JSON.stringify(err).includes('not_found')) throw new NotFoundError(path);
      throw new ConflictError(path);
    }
    if (!res.ok) throw new StorageOfflineError(`delete ${res.status}`);
  }

  async createFolder(path: string): Promise<void> {
    const res = await this.call(`${API}/files/create_folder_v2`, json({ path, autorename: false }));
    if (!res.ok && res.status !== 409) throw new StorageOfflineError(`folder ${res.status}`);
  }

  /** Needs the sharing.write / sharing.read scopes. Returns a direct-download link. */
  async publicLink(path: string): Promise<string> {
    const res = await this.call(`${API}/sharing/create_shared_link_with_settings`, json({ path, settings: { requested_visibility: 'public', access: 'viewer' } }));
    let url: string | undefined;
    if (res.ok) url = (await res.json()).url;
    else if (res.status === 409) {
      const err = await res.json().catch(() => ({}));
      url = err?.error?.shared_link_already_exists?.metadata?.url;
      if (!url) {
        const list = await this.call(`${API}/sharing/list_shared_links`, json({ path, direct_only: true }));
        url = (await list.json()).links?.[0]?.url;
      }
    }
    if (!url) throw new StorageOfflineError(`share ${res.status}`);
    const u = new URL(url);
    u.searchParams.set('dl', '1'); // direct download instead of the preview page
    return u.toString();
  }

  async waitForChanges(cursor: string, timeoutS: number): Promise<{ changes: boolean; backoffS?: number }> {
    let res: Response;
    try {
      res = await fetch(`${NOTIFY}/files/list_folder/longpoll`, { ...json({ cursor, timeout: timeoutS }), credentials: 'omit' });
    } catch {
      throw new StorageOfflineError('longpoll');
    }
    if (!res.ok) throw new StorageOfflineError(`longpoll ${res.status}`);
    const j = await res.json();
    return { changes: !!j.changes, backoffS: j.backoff };
  }
}

/** Dropbox-API-Arg must be ASCII: escape everything else (task titles can be any language). */
function apiArg(o: unknown): string {
  return JSON.stringify(o).replace(/[\u007f-￿]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}
