// Google sign-in for Drive sync, per platform. Tokens follow the same rules as API keys:
// web → memory only; Windows/Android → OS keystore (refresh token) / Google Play services.
import { platform } from '../adapters/platform';
import { cloudApps } from '../config';
import { secrets } from '../adapters/secrets';
import { createPkce } from '../storage/dropbox';
import { StorageAuthError } from '../storage/storageAdapter';

const env = import.meta.env as Record<string, string | undefined>;
export const GOOGLE = {
  // Build values, or your own from Settings → Sync (cloudApps).
  get webClientId(): string {
    return cloudApps().googleWeb?.trim() || (env.VITE_GOOGLE_CLIENT_ID_WEB ?? '');
  },
  get desktopClientId(): string {
    return cloudApps().googleDesktop?.trim() || (env.VITE_GOOGLE_CLIENT_ID_DESKTOP ?? '');
  },
  // Google issues a "secret" for installed (desktop) apps that is not confidential by design.
  get desktopClientSecret(): string {
    return cloudApps().googleDesktopSecret?.trim() || (env.VITE_GOOGLE_CLIENT_SECRET_DESKTOP ?? '');
  },
  // drive.file: only files and folders this app creates. Use ".../auth/drive" if Zapier must write
  // into Inbox_Drops (files made by another app are invisible under drive.file).
  scope: env.VITE_GOOGLE_DRIVE_SCOPE ?? 'https://www.googleapis.com/auth/drive.file',
  /** D5: Windows and web write events with the Google Calendar API (Android uses the phone's calendars). */
  calendarScope: 'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.readonly',
  loopbackPort: 53683,
};

/** Drive scope, plus Calendar on Windows and web. */
export const scopes = () => (platform === 'capacitor' ? GOOGLE.scope : `${GOOGLE.scope} ${GOOGLE.calendarScope}`);

export function googleConfigured(): boolean {
  if (platform === 'tauri') return !!GOOGLE.desktopClientId;
  // Android signs in through Google Play services (the app's own OAuth client), no ID needed here.
  if (platform === 'capacitor') return true;
  return !!GOOGLE.webClientId;
}

interface Tok {
  access_token: string;
  expires_at: number;
  refresh_token?: string;
}
const SECRET = 'google_tokens';
let tok: Tok | null = null;

async function load(): Promise<Tok | null> {
  if (tok || platform === 'web') return tok;
  const raw = await secrets.get(SECRET).catch(() => null);
  tok = raw ? (JSON.parse(raw) as Tok) : null;
  return tok;
}
async function save(t: Tok | null) {
  tok = t;
  if (platform === 'web') return;
  if (t) await secrets.set(SECRET, JSON.stringify(t));
  else await secrets.remove(SECRET);
}

// ---------- web: Google Identity Services token client ----------

type TokenClient = { requestAccessToken: (o?: { prompt?: string }) => void };
declare global {
  interface Window {
    google?: { accounts: { oauth2: { initTokenClient: (o: { client_id: string; scope: string; callback: (r: { access_token?: string; expires_in?: number; error?: string }) => void }) => TokenClient; revoke: (t: string, cb?: () => void) => void } } };
  }
}
let gis: Promise<void> | null = null;
function loadGis(): Promise<void> {
  gis ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Could not load Google sign-in'));
    document.head.appendChild(s);
  });
  return gis;
}
async function webToken(prompt: '' | 'consent'): Promise<Tok> {
  await loadGis();
  return new Promise((resolve, reject) => {
    const client = window.google!.accounts.oauth2.initTokenClient({
      client_id: GOOGLE.webClientId,
      scope: scopes(),
      callback: (r) => (r.access_token ? resolve({ access_token: r.access_token, expires_at: Date.now() + ((r.expires_in ?? 3600) - 60) * 1000 }) : reject(new StorageAuthError(r.error ?? 'denied'))),
    });
    client.requestAccessToken({ prompt });
  });
}

// ---------- Windows: PKCE + loopback (installed-app flow) ----------

async function desktopToken(): Promise<Tok> {
  const { verifier, challenge } = await createPkce();
  const redirect = `http://127.0.0.1:${GOOGLE.loopbackPort}/auth/google`;
  const state = crypto.randomUUID();
  const url =
    'https://accounts.google.com/o/oauth2/v2/auth?' +
    new URLSearchParams({ client_id: GOOGLE.desktopClientId, redirect_uri: redirect, response_type: 'code', scope: scopes(), code_challenge: challenge, code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent', state });
  const { invoke } = await import('@tauri-apps/api/core');
  const r = await invoke<{ code: string; state: string }>('oauth_loopback', { url, port: GOOGLE.loopbackPort });
  if (r.state !== state) throw new StorageAuthError('state mismatch');
  return tokenRequest({ code: r.code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirect });
}

async function tokenRequest(body: Record<string, string>): Promise<Tok> {
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: GOOGLE.desktopClientId, client_secret: GOOGLE.desktopClientSecret, ...body }),
    credentials: 'omit',
  });
  if (!res.ok) throw new StorageAuthError(`token ${res.status}`);
  const j = await res.json();
  return { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: Date.now() + (j.expires_in - 60) * 1000 };
}

// ---------- Android: Google Play services (AuthorizationClient, in the app's own plugin) ----------

async function androidAuth(): Promise<Tok> {
  const { TriageNative } = await import('../adapters/nativePlugin');
  // Shows Google's consent sheet the first time; afterwards returns a fresh token silently.
  const { accessToken } = await TriageNative.googleAuthorize({ scope: GOOGLE.scope });
  return { access_token: accessToken, expires_at: Date.now() + 50 * 60 * 1000 };
}

// ---------- public ----------

export const googleAuth = {
  async connected(): Promise<boolean> {
    return (await load()) !== null;
  },
  async signIn(): Promise<void> {
    if (platform === 'web') await save(await webToken('consent'));
    else if (platform === 'tauri') await save(await desktopToken());
    else await save(await androidAuth());
  },
  async accessToken(): Promise<string> {
    const t = await load();
    if (!t) throw new StorageAuthError('not connected');
    if (Date.now() < t.expires_at) return t.access_token;
    if (platform === 'tauri' && t.refresh_token) {
      const fresh = await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh_token });
      await save({ ...fresh, refresh_token: t.refresh_token });
    } else if (platform === 'capacitor') {
      await save(await androidAuth());
    } else {
      await save(await webToken('')); // silent if the user already consented
    }
    return tok!.access_token;
  },
  expire() {
    if (tok) tok.expires_at = 0;
  },
  async signOut(): Promise<void> {
    const t = tok;
    if (platform === 'web' && t && window.google) window.google.accounts.oauth2.revoke(t.access_token);
    await save(null);
  },
};
