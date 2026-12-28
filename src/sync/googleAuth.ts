// Google sign-in for Drive sync and Calendar, per platform.
import { platform } from '../adapters/platform';
import { cloudApps } from '../config';
import { SECRET_GOOGLE, secrets } from '../adapters/secrets';
import { createPkce } from '../storage/dropbox';
import { StorageAuthError, StorageOfflineError } from '../storage/storageAdapter';
import { syncLog } from './syncLog';

const env = import.meta.env as Record<string, string | undefined>;
const LS_WEB_TOKENS = 'hacer.googleTokens';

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

export type GoogleAuthPurpose = 'drive' | 'calendar';

/** Request only Drive scopes for Drive sync so users don't have to enable Calendar API too. */
export const scopes = (purpose: GoogleAuthPurpose = 'drive'): string => {
  if (purpose === 'calendar' && platform !== 'capacitor') return `${GOOGLE.scope} ${GOOGLE.calendarScope}`;
  return GOOGLE.scope;
};

export function googleConfigured(): boolean {
  if (platform === 'tauri') return !!GOOGLE.desktopClientId;
  // Android can use either a user-entered Desktop OAuth client (loopback) or Play Services.
  if (platform === 'capacitor') return true;
  return !!GOOGLE.webClientId;
}

interface Tok {
  access_token: string;
  expires_at: number;
  refresh_token?: string;
  scope?: string;
}

let tok: Tok | null = null;
let refreshInFlight: Promise<string> | null = null;

async function load(): Promise<Tok | null> {
  if (tok) return tok;
  if (platform === 'web') {
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(LS_WEB_TOKENS) : null;
      tok = raw ? (JSON.parse(raw) as Tok) : null;
    } catch {
      tok = null;
    }
    return tok;
  }
  const raw = await secrets.get(SECRET_GOOGLE).catch(() => null);
  tok = raw ? (JSON.parse(raw) as Tok) : null;
  return tok;
}

async function save(t: Tok | null) {
  tok = t;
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
  if (t) await secrets.set(SECRET_GOOGLE, JSON.stringify(t));
  else await secrets.remove(SECRET_GOOGLE);
}

// ---------- web: Google Identity Services token client ----------

type TokenClient = { requestAccessToken: (o?: { prompt?: string }) => void };
declare global {
  interface Window {
    google?: {
      accounts: {
        oauth2: {
          initTokenClient: (o: {
            client_id: string;
            scope: string;
            include_granted_scopes?: boolean;
            callback: (r: { access_token?: string; expires_in?: number; scope?: string; error?: string; error_description?: string }) => void;
            error_callback?: (err: { type?: string; message?: string }) => void;
          }) => TokenClient;
          revoke: (t: string, cb?: () => void) => void;
        };
      };
    };
  }
}

let gis: Promise<void> | null = null;
function loadGis(): Promise<void> {
  if (typeof window !== 'undefined' && window.google?.accounts?.oauth2) return Promise.resolve();
  gis ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      gis = null;
      reject(new StorageOfflineError('Could not load Google sign-in script (accounts.google.com/gsi/client).'));
    };
    document.head.appendChild(s);
  });
  return gis;
}

async function webToken(prompt: '' | 'consent', purpose: GoogleAuthPurpose): Promise<Tok> {
  if (!GOOGLE.webClientId) {
    throw new StorageAuthError('No Google Web client ID configured.', {
      hint: `In Google Cloud Console → Credentials → Create OAuth client ID (Web application) and add ${typeof location !== 'undefined' ? location.origin : 'this site'} as an Authorized JavaScript origin.`,
    });
  }
  await loadGis();
  const reqScope = scopes(purpose);
  syncLog.info('Google Drive', 'auth', `Requesting Google web token (${purpose}, prompt=${prompt || 'silent'})`);
  return new Promise((resolve, reject) => {
    const client = window.google!.accounts.oauth2.initTokenClient({
      client_id: GOOGLE.webClientId,
      scope: reqScope,
      include_granted_scopes: true,
      callback: (r) => {
        if (r.access_token) {
          syncLog.info('Google Drive', 'auth', `Google web token granted (scopes: ${r.scope || reqScope})`);
          resolve({ access_token: r.access_token, expires_at: Date.now() + ((r.expires_in ?? 3600) - 60) * 1000, scope: r.scope });
        } else {
          const msg = r.error_description || r.error || 'Google sign-in was denied';
          syncLog.error('Google Drive', 'auth', `Google web sign-in error: ${msg}`);
          reject(
            new StorageAuthError(msg, {
              detail: r.error,
              hint:
                r.error === 'access_denied'
                  ? 'If your Google Cloud app is in Testing mode, add your Google account under OAuth consent screen → Test users.'
                  : `Check that ${typeof location !== 'undefined' ? location.origin : 'this site'} is listed under Authorized JavaScript origins in Google Cloud Console.`,
            }),
          );
        }
      },
      error_callback: (err) => {
        const msg = err?.type === 'popup_closed' ? 'Google sign-in popup was closed before finishing.' : err?.type === 'popup_failed_to_open' ? 'Google sign-in popup was blocked by the browser.' : err?.message || err?.type || 'Google sign-in failed';
        syncLog.error('Google Drive', 'auth', msg);
        reject(new StorageAuthError(msg));
      },
    });
    client.requestAccessToken({ prompt });
  });
}

// ---------- Desktop (Windows) + Android loopback: PKCE + installed-app flow ----------

function assertDesktopConfig() {
  if (!GOOGLE.desktopClientId) {
    throw new StorageAuthError('No Google Desktop client ID configured.', {
      hint: 'In Google Cloud Console, enable Google Drive API, create an OAuth client of type "Desktop app", and paste both its Client ID and Client secret in Settings → Sync.',
    });
  }
  if (!GOOGLE.desktopClientSecret) {
    throw new StorageAuthError('Google Desktop client secret is missing.', {
      hint: 'Google requires the Client secret from your "Desktop app" OAuth client during token exchange (even with PKCE). Paste it in Settings → Sync → Google Drive.',
    });
  }
}

async function loopbackToken(purpose: GoogleAuthPurpose): Promise<Tok> {
  assertDesktopConfig();
  const { verifier, challenge } = await createPkce();
  const redirect = `http://127.0.0.1:${GOOGLE.loopbackPort}/auth/google`;
  const state = crypto.randomUUID();
  const reqScope = scopes(purpose);
  const url =
    'https://accounts.google.com/o/oauth2/v2/auth?' +
    new URLSearchParams({
      client_id: GOOGLE.desktopClientId,
      redirect_uri: redirect,
      response_type: 'code',
      scope: reqScope,
      include_granted_scopes: 'true',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      access_type: 'offline',
      prompt: 'consent',
      state,
    });
  syncLog.info('Google Drive', 'auth', `Starting Google loopback OAuth (${platform}, purpose=${purpose}, port=${GOOGLE.loopbackPort})`);

  let r: { code: string; state: string };
  if (platform === 'tauri') {
    const { invoke } = await import('@tauri-apps/api/core');
    r = await invoke<{ code: string; state: string }>('oauth_loopback', { url, port: GOOGLE.loopbackPort });
  } else {
    const { TriageNative } = await import('../adapters/nativePlugin');
    r = await TriageNative.oauthLoopback({ url, port: GOOGLE.loopbackPort });
  }
  if (r.state !== state) throw new StorageAuthError('Google OAuth state mismatch.');
  return tokenRequest({ code: r.code, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirect });
}

async function tokenRequest(body: Record<string, string>): Promise<Tok> {
  const params: Record<string, string> = { client_id: GOOGLE.desktopClientId, ...body };
  if (GOOGLE.desktopClientSecret) params.client_secret = GOOGLE.desktopClientSecret;
  let res: Response;
  try {
    res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params),
      credentials: 'omit',
    });
  } catch (e) {
    throw new StorageOfflineError('Could not reach Google to exchange OAuth token.', { detail: String(e) });
  }
  if (!res.ok) {
    const raw = await res.text().catch(() => '');
    let errCode = '';
    let desc = raw.slice(0, 240);
    try {
      const j = JSON.parse(raw) as { error?: string; error_description?: string };
      errCode = j.error ?? '';
      desc = j.error_description || j.error || desc;
    } catch {
      /* non-json */
    }
    syncLog.error('Google Drive', 'token', `Google token request failed (${res.status}): ${desc}`);
    const hint =
      errCode === 'invalid_client' || desc.toLowerCase().includes('client_secret')
        ? 'Check your Google Desktop Client ID and Client secret in Settings → Sync. Make sure the OAuth client type in Google Cloud Console is "Desktop app".'
        : errCode === 'redirect_uri_mismatch'
          ? 'Make sure your Google OAuth client type is "Desktop app" (Desktop apps allow http://127.0.0.1 loopback automatically).'
          : errCode === 'invalid_grant'
            ? 'Your Google session expired or was revoked. Sign out and reconnect Google Drive.'
            : undefined;
    throw new StorageAuthError(`Google token error (${res.status}): ${desc || 'unknown error'}`, { detail: errCode || desc, hint });
  }
  const j = (await res.json()) as { access_token: string; refresh_token?: string; expires_in?: number; scope?: string };
  syncLog.info('Google Drive', 'auth', `Google token issued (refresh=${j.refresh_token ? 'yes' : 'no'}, scopes=${j.scope || 'default'})`);
  return {
    access_token: j.access_token,
    refresh_token: j.refresh_token,
    expires_at: Date.now() + ((j.expires_in ?? 3600) - 60) * 1000,
    scope: j.scope,
  };
}

// ---------- Android: Desktop loopback (if user entered client ID) OR Google Play services ----------

async function androidAuth(purpose: GoogleAuthPurpose): Promise<Tok> {
  if (GOOGLE.desktopClientId) {
    return loopbackToken(purpose);
  }
  syncLog.info('Google Drive', 'auth', 'Requesting Google Play Services authorization on Android');
  const { TriageNative } = await import('../adapters/nativePlugin');
  try {
    const { accessToken } = await TriageNative.googleAuthorize({ scope: GOOGLE.scope });
    if (!accessToken) throw new Error('Google Play Services returned an empty access token');
    syncLog.info('Google Drive', 'auth', 'Google Play Services token granted');
    return { access_token: accessToken, expires_at: Date.now() + 50 * 60 * 1000 };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    syncLog.error('Google Drive', 'auth', `Android Play Services sign-in failed: ${msg}`);
    throw new StorageAuthError(`Google Play Services sign-in failed: ${msg}`, {
      detail: msg,
      hint: 'Debug/sideloaded APKs are not linked to a Google Cloud SHA-1 fingerprint. Tap "Use my own Google client ID" below and enter a Google "Desktop app" Client ID + secret (the same one used on Windows), or use GitHub / Backup File sync instead.',
    });
  }
}

// ---------- public ----------

export const googleAuth = {
  async connected(): Promise<boolean> {
    return (await load()) !== null;
  },
  async signIn(purpose: GoogleAuthPurpose = 'drive'): Promise<void> {
    if (platform === 'web') await save(await webToken('consent', purpose));
    else if (platform === 'tauri') await save(await loopbackToken(purpose));
    else await save(await androidAuth(purpose));
  },
  async accessToken(): Promise<string> {
    const t = await load();
    if (!t) throw new StorageAuthError('Not connected to Google Drive.');
    if (Date.now() < t.expires_at) return t.access_token;
    if (!refreshInFlight) {
      refreshInFlight = (async () => {
        syncLog.info('Google Drive', 'auth', 'Refreshing expired Google access token');
        if ((platform === 'tauri' || (platform === 'capacitor' && GOOGLE.desktopClientId)) && t.refresh_token) {
          const fresh = await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refresh_token });
          await save({ ...fresh, refresh_token: fresh.refresh_token || t.refresh_token });
        } else if (platform === 'capacitor') {
          await save(await androidAuth('drive'));
        } else {
          await save(await webToken('', 'drive')); // silent if the user already consented
        }
        return tok!.access_token;
      })().finally(() => {
        refreshInFlight = null;
      });
    }
    return refreshInFlight;
  },
  expire() {
    if (tok) tok.expires_at = 0;
  },
  async signOut(): Promise<void> {
    const t = tok;
    if (platform === 'web' && t && window.google) window.google.accounts.oauth2.revoke(t.access_token);
    await save(null);
    syncLog.info('Google Drive', 'auth', 'Signed out of Google.');
  },
};
