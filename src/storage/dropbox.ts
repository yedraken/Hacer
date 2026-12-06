// Dropbox HTTP API v2, App Folder access, PKCE (no client secret ships).
// The app folder (Dropbox shows it as /Apps/<app name>/) is the app root, i.e. "/MyApp" in the spec.
import { dropboxAppKey } from '../config';
import { platform } from '../adapters/platform';
import { SECRET_DROPBOX, secrets } from '../adapters/secrets';
import { syncLog } from '../sync/syncLog';
import { ConflictError, NotFoundError, StorageAuthError, StorageOfflineError, type ListResult, type RemoteEntry, type StorageAdapter } from './storageAdapter';

interface Tokens {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  scope?: string;
}

const API = 'https://api.dropboxapi.com/2';
const CONTENT = 'https://content.dropboxapi.com/2';
const NOTIFY = 'https://notify.dropboxapi.com/2';
const LS_WEB_TOKENS = 'hacer.dropboxTokens';

/** Scopes required for two-way sync (read + write files and metadata). */
export const DROPBOX_REQUIRED_SCOPES = [
  'files.metadata.read',
  'files.metadata.write',
  'files.content.read',
  'files.content.write',
] as const;

const PERMISSION_HINT =
  'Open dropbox.com/developers/apps → your app → Permissions tab, tick files.metadata.read, files.metadata.write, files.content.read, and files.content.write, click Submit at the bottom of the page, then sign out and reconnect.';

let memTokens: Tokens | null = null;
let refreshInFlight: Promise<string> | null = null;

async function loadTokens(): Promise<Tokens | null> {
  if (memTokens) return memTokens;
  if (platform === 'web') {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(LS_WEB_TOKENS) : null;
      memTokens = raw ? (JSON.parse(raw) as Tokens) : null;
    } catch {
      memTokens = null;
    }
    return memTokens;
  }
  const raw = await secrets.get(SECRET_DROPBOX).catch(() => null);
  memTokens = raw ? (JSON.parse(raw) as Tokens) : null;
  return memTokens;
}

async function saveTokens(t: Tokens | null): Promise<void> {
  memTokens = t;
  if (platform === 'web') {
    try {
      if (typeof localStorage === 'undefined') return;
      if (t) localStorage.setItem(LS_WEB_TOKENS, JSON.stringify(t));
      else localStorage.removeItem(LS_WEB_TOKENS);
    } catch {
      /* private mode */
    }
    return;
  }
  if (t) await secrets.set(SECRET_DROPBOX, JSON.stringify(t));
  else await secrets.remove(SECRET_DROPBOX);
}

/** Exported for diagnostics / tests. */
export async function dropboxGrantedScopes(): Promise<string[]> {
  const t = await loadTokens();
  return (t?.scope ?? '').split(/\s+/).filter(Boolean);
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

/**
 * Builds the Dropbox OAuth2 authorize URL, explicitly requesting read + write scopes
 * and forcing re-approval so updated write permissions take effect.
 * No redirect (null): Dropbox shows a code to paste back into the app. Works on every device.
 */
export function authorizeUrl(challenge: string, redirectUri: string | null, state: string): string {
  const p = new URLSearchParams({
    client_id: dropboxAppKey(),
    response_type: 'code',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    token_access_type: 'offline',
    // No "scope": Dropbox then grants every permission ticked on the app. Asking for scopes the app
    // hasn't got makes Dropbox stop with "No scope requested can be granted for this app"; this
    // way sign-in goes through and exchangeCode says exactly which boxes are missing.
    force_reapprove: 'true',
    ...(redirectUri ? { redirect_uri: redirectUri, state } : {}),
  });
  return `https://www.dropbox.com/oauth2/authorize?${p}`;
}

export function missingDropboxScopes(scopeStr: string | undefined): string[] {
  if (!scopeStr || !scopeStr.trim()) return [];
  const granted = new Set(scopeStr.split(/\s+/).filter(Boolean));
  return DROPBOX_REQUIRED_SCOPES.filter((s) => !granted.has(s));
}

async function parseErrorBody(res: Response): Promise<{ summary: string; requiredScope?: string; raw: string }> {
  const raw = await res.text().catch(() => '');
  if (!raw) return { summary: `HTTP ${res.status}`, raw: '' };
  try {
    const j = JSON.parse(raw) as {
      error_description?: string;
      error_summary?: string;
      error?: string | { '.tag'?: string; required_scope?: string };
    };
    const requiredScope = typeof j.error === 'object' ? j.error?.required_scope : undefined;
    const summary =
      j.error_description ||
      j.error_summary ||
      (typeof j.error === 'string' ? j.error : j.error?.['.tag']) ||
      `HTTP ${res.status}`;
    return { summary, requiredScope, raw };
  } catch {
    return { summary: raw.slice(0, 240), raw };
  }
}

async function tokenRequest(body: Record<string, string>): Promise<{ access_token: string; refresh_token?: string; expires_at: number; scope?: string }> {
  const appKey = dropboxAppKey();
  if (!appKey) {
    throw new StorageAuthError('No Dropbox App key configured.', {
      hint: 'Enter your Dropbox App key in Settings → Sync → Dropbox.',
    });
  }
  let res: Response;
  try {
    res = await fetch('https://api.dropboxapi.com/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: appKey, ...body }),
      credentials: 'omit',
    });
  } catch (e) {
    throw new StorageOfflineError('Could not reach Dropbox to complete sign-in.', { detail: String(e) });
  }
  if (!res.ok) {
    const err = await parseErrorBody(res);
    syncLog.error('Dropbox', 'token', `Token request failed (${res.status}): ${err.summary}`);
    const hint = err.summary.includes('redirect_uri')
      ? 'The redirect URI is not registered in your Dropbox app. Use "Sign in with a code" instead, or add the redirect URI shown in Settings under OAuth 2 → Redirect URIs.'
      : err.summary.includes('code') || err.summary.includes('invalid_grant')
        ? 'Authorization codes expire quickly and can only be used once. Start sign-in again and paste the new code straight away.'
        : undefined;
    throw new StorageAuthError(`Dropbox token error (${res.status}): ${err.summary}`, { detail: err.summary, hint });
  }
  const j = (await res.json()) as { access_token: string; refresh_token?: string; expires_in?: number; scope?: string };
  return {
    access_token: j.access_token,
    refresh_token: j.refresh_token,
    expires_at: Date.now() + ((j.expires_in ?? 14400) - 60) * 1000,
    scope: j.scope,
  };
}

export async function exchangeCode(code: string, verifier: string, redirectUri: string | null): Promise<void> {
  syncLog.info('Dropbox', 'auth', `Exchanging authorization code (${redirectUri ? 'redirect' : 'code'} flow)`);
  const t = await tokenRequest({
    code: code.trim(),
    grant_type: 'authorization_code',
    code_verifier: verifier,
    ...(redirectUri ? { redirect_uri: redirectUri } : {}),
  });
  syncLog.info('Dropbox', 'auth', `Token issued. Granted scopes: ${t.scope || '(not reported)'}`);
  const missing = missingDropboxScopes(t.scope);
  if (missing.length > 0) {
    const msg = `Dropbox only granted read permissions (missing: ${missing.join(', ')})`;
    syncLog.error('Dropbox', 'auth', msg, PERMISSION_HINT);
    throw new StorageAuthError(msg, { detail: `Granted: ${t.scope}`, hint: PERMISSION_HINT });
  }
  await saveTokens({ access_token: t.access_token, refresh_token: t.refresh_token ?? '', expires_at: t.expires_at, scope: t.scope });
  syncLog.info('Dropbox', 'auth', 'Dropbox connected with read + write permissions.');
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
    syncLog.info('Dropbox', 'auth', 'Signed out of Dropbox.');
  }

  private async accessToken(): Promise<string> {
    const t = await loadTokens();
    if (!t) throw new StorageAuthError('Not connected to Dropbox.');
    if (Date.now() < t.expires_at) return t.access_token;
    if (!t.refresh_token) {
      throw new StorageAuthError('Dropbox session expired and has no refresh token.', {
        hint: 'Sign out and reconnect Dropbox so Hacer can obtain a fresh offline token.',
      });
    }
    if (!refreshInFlight) {
      refreshInFlight = (async () => {
        syncLog.info('Dropbox', 'auth', 'Refreshing expired Dropbox access token');
        const fresh = await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh_token });
        await saveTokens({
          access_token: fresh.access_token,
          refresh_token: fresh.refresh_token || t.refresh_token,
          expires_at: fresh.expires_at,
          scope: fresh.scope || t.scope,
        });
        return fresh.access_token;
      })().finally(() => {
        refreshInFlight = null;
      });
    }
    return refreshInFlight;
  }

  private async throwHttpError(res: Response, op: string): Promise<never> {
    const err = await parseErrorBody(res);
    const lower = `${err.summary} ${err.raw}`.toLowerCase();
    if (
      res.status === 400 ||
      res.status === 403 ||
      err.requiredScope ||
      lower.includes('missing_scope') ||
      lower.includes('not permitted') ||
      lower.includes('required_scope')
    ) {
      const scopeNote = err.requiredScope ? ` (missing scope: ${err.requiredScope})` : '';
      const isPerm = res.status === 403 || !!err.requiredScope || lower.includes('scope') || lower.includes('permitted');
      if (isPerm) {
        throw new StorageAuthError(`Dropbox permission denied on ${op}${scopeNote}`, {
          detail: err.summary,
          hint: PERMISSION_HINT,
        });
      }
      throw new StorageOfflineError(`Dropbox rejected ${op} (${res.status}): ${err.summary}`, { detail: err.summary });
    }
    throw new StorageOfflineError(`Dropbox ${op} failed (${res.status}): ${err.summary}`, { detail: err.summary });
  }

  private async call(url: string, init: RequestInit, op: string, retried = false): Promise<Response> {
    const token = await this.accessToken();
    let res: Response;
    try {
      res = await fetch(url, { ...init, credentials: 'omit', headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}` } });
    } catch (e) {
      throw new StorageOfflineError(`Network error during Dropbox ${op}`, { detail: e instanceof Error ? e.message : String(e) });
    }
    if (res.status === 401 && !retried && memTokens) {
      memTokens.expires_at = 0;
      return this.call(url, init, op, true);
    }
    if (res.status === 401) {
      const err = await parseErrorBody(res);
      throw new StorageAuthError(`Dropbox rejected credentials (${err.summary})`, {
        detail: err.summary,
        hint: 'Sign out and reconnect Dropbox.',
      });
    }
    if (res.status === 429) {
      const retryAfter = res.headers.get('Retry-After');
      throw new StorageOfflineError(`Dropbox rate limit (429)${retryAfter ? ` — retry after ${retryAfter}s` : ''}`);
    }
    if (res.status >= 500) {
      const err = await parseErrorBody(res);
      throw new StorageOfflineError(`Dropbox server error (${res.status}): ${err.summary}`);
    }
    return res;
  }

  async list(cursor: string | null): Promise<ListResult> {
    const out: ListResult = { files: [], deleted: [], folders: [], cursor: '', reset: cursor === null };
    let res = cursor
      ? await this.call(`${API}/files/list_folder/continue`, json({ cursor }), 'list_continue')
      : await this.call(`${API}/files/list_folder`, json({ path: '', recursive: true, include_deleted: false }), 'list');
    if (cursor && res.status === 409) {
      syncLog.warn('Dropbox', 'list', 'Sync cursor expired; doing a full folder listing');
      return this.list(null); // cursor expired → full listing
    }
    if (!res.ok) await this.throwHttpError(res, 'list');
    for (;;) {
      const body = await res.json();
      for (const e of body.entries) {
        if (e['.tag'] === 'file') out.files.push({ path: e.path_display, rev: e.rev, serverModified: Date.parse(e.server_modified) });
        else if (e['.tag'] === 'folder') out.folders.push(e.path_display);
        else if (e['.tag'] === 'deleted') out.deleted.push(String(e.path_lower));
      }
      out.cursor = body.cursor;
      if (!body.has_more) break;
      res = await this.call(`${API}/files/list_folder/continue`, json({ cursor: body.cursor }), 'list_continue');
      if (!res.ok) await this.throwHttpError(res, 'list_continue');
    }
    return out;
  }

  async download(path: string): Promise<{ content: string; rev: string }> {
    const res = await this.call(`${CONTENT}/files/download`, { method: 'POST', headers: { 'Dropbox-API-Arg': apiArg({ path }) } }, `download ${path}`);
    if (res.status === 409) throw new NotFoundError(path);
    if (!res.ok) await this.throwHttpError(res, `download ${path}`);
    const meta = JSON.parse(res.headers.get('dropbox-api-result') ?? '{}') as { rev?: string };
    return { content: await res.text(), rev: meta.rev ?? '' };
  }

  async upload(path: string, content: string, rev: string | null): Promise<{ rev: string }> {
    const mode = rev ? { '.tag': 'update', update: rev } : { '.tag': 'add' };
    const res = await this.call(
      `${CONTENT}/files/upload`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': apiArg({ path, mode, autorename: false, mute: true, strict_conflict: true }) },
        body: new TextEncoder().encode(content),
      },
      `upload ${path}`,
    );
    if (res.status === 409) throw new ConflictError(path);
    if (!res.ok) await this.throwHttpError(res, `upload ${path}`);
    const j = (await res.json()) as RemoteEntry & { rev: string };
    return { rev: j.rev };
  }

  async remove(path: string, rev?: string | null): Promise<void> {
    const res = await this.call(`${API}/files/delete_v2`, json(rev ? { path, parent_rev: rev } : { path }), `delete ${path}`);
    if (res.status === 409) {
      const err = await res.json().catch(() => ({}));
      if (JSON.stringify(err).includes('not_found')) throw new NotFoundError(path);
      throw new ConflictError(path);
    }
    if (!res.ok) await this.throwHttpError(res, `delete ${path}`);
  }

  async createFolder(path: string): Promise<void> {
    const res = await this.call(`${API}/files/create_folder_v2`, json({ path, autorename: false }), `mkdir ${path}`);
    if (!res.ok && res.status !== 409) await this.throwHttpError(res, `mkdir ${path}`);
  }

  /** Needs the sharing.write / sharing.read scopes. Returns a direct-download link. */
  async publicLink(path: string): Promise<string> {
    const res = await this.call(`${API}/sharing/create_shared_link_with_settings`, json({ path, settings: { requested_visibility: 'public', access: 'viewer' } }), 'share');
    let url: string | undefined;
    if (res.ok) url = (await res.json()).url;
    else if (res.status === 409) {
      const err = await res.json().catch(() => ({}));
      url = err?.error?.shared_link_already_exists?.metadata?.url;
      if (!url) {
        const list = await this.call(`${API}/sharing/list_shared_links`, json({ path, direct_only: true }), 'share_list');
        url = (await list.json()).links?.[0]?.url;
      }
    }
    if (!url) return await this.throwHttpError(res, 'share');
    const u = new URL(url);
    u.searchParams.set('dl', '1'); // direct download instead of the preview page
    return u.toString();
  }

  async waitForChanges(cursor: string, timeoutS: number): Promise<{ changes: boolean; backoffS?: number }> {
    let res: Response;
    try {
      res = await fetch(`${NOTIFY}/files/list_folder/longpoll`, { ...json({ cursor, timeout: timeoutS }), credentials: 'omit' });
    } catch {
      throw new StorageOfflineError('Dropbox longpoll network error');
    }
    if (!res.ok) throw new StorageOfflineError(`Dropbox longpoll ${res.status}`);
    const j = await res.json();
    return { changes: !!j.changes, backoffS: j.backoff };
  }

  /** Verifies read + write + delete permissions live against Dropbox. */
  async testConnection(): Promise<{ ok: boolean; message: string; detail?: string }> {
    const probe = `/.hacer_sync_check_${Date.now()}.txt`;
    syncLog.info('Dropbox', 'test', 'Testing Dropbox read & write permissions…');
    try {
      const listing = await this.list(null);
      const uploaded = await this.upload(probe, 'ok', null);
      await this.download(probe);
      await this.remove(probe, uploaded.rev).catch(() => this.remove(probe));
      const msg = `Read + write verified (${listing.files.length} files in app folder).`;
      syncLog.info('Dropbox', 'test', msg);
      return { ok: true, message: msg };
    } catch (e) {
      const err = syncLog.recordError('Dropbox', 'test', e);
      return { ok: false, message: err.message, detail: err.hint || err.detail };
    }
  }
}

/** Dropbox-API-Arg must be ASCII: escape everything else (task titles can be any language). */
function apiArg(o: unknown): string {
  return JSON.stringify(o).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}
