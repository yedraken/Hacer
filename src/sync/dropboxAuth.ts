// Platform-specific Dropbox sign-in (spec §3.1 redirects + code flow).
import { cloudApps, TAURI_OAUTH_PORT, WEB_ORIGIN } from '../config';
import { platform } from '../adapters/platform';
import { authorizeUrl, createPkce, exchangeCode } from '../storage/dropbox';
import { syncLog } from './syncLog';

const PENDING_KEY = 'dropbox_pkce';
const CALLBACK_PATH = '/auth/dropbox';

export function redirectUri(): string {
  if (platform === 'tauri') return `http://127.0.0.1:${TAURI_OAUTH_PORT}${CALLBACK_PATH}`;
  return `${WEB_ORIGIN}${CALLBACK_PATH}`; // web, and the Android App Link
}

function randomState(): string {
  const a = new Uint8Array(16);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Starts sign-in. Resolves true once tokens are stored (Tauri/Android); the web flow navigates away. */
export async function connectDropbox(): Promise<boolean> {
  const { verifier, challenge } = await createPkce();
  const state = randomState();
  const uri = redirectUri();
  const url = authorizeUrl(challenge, uri, state);
  syncLog.info('Dropbox', 'auth', `Starting Dropbox OAuth (${platform}, redirect=${uri})`);

  if (platform === 'web') {
    sessionStorage.setItem(PENDING_KEY, JSON.stringify({ verifier, state }));
    location.assign(url);
    return false;
  }

  if (platform === 'tauri') {
    const { invoke } = await import('@tauri-apps/api/core');
    // Rust opens the system browser and waits on the loopback port for the redirect.
    const r = await invoke<{ code: string; state: string }>('oauth_loopback', { url, port: TAURI_OAUTH_PORT });
    if (r.state !== state) throw new Error('OAuth state mismatch');
    await exchangeCode(r.code, verifier, uri);
    return true;
  }

  // Android: system browser, then the https App Link brings the user back.
  const [{ Browser }, { App }] = await Promise.all([import('@capacitor/browser'), import('@capacitor/app')]);
  return new Promise<boolean>((resolve, reject) => {
    let handle: { remove: () => void } | null = null;
    App.addListener('appUrlOpen', async ({ url: back }) => {
      const u = new URL(back);
      if (!u.pathname.startsWith(CALLBACK_PATH)) return;
      handle?.remove();
      await Browser.close().catch(() => {});
      const err = u.searchParams.get('error_description') || u.searchParams.get('error');
      if (err) {
        syncLog.error('Dropbox', 'auth', `Dropbox returned OAuth error: ${err}`);
        return reject(new Error(err));
      }
      const code = u.searchParams.get('code');
      if (!code || u.searchParams.get('state') !== state) return reject(new Error('Sign-in cancelled'));
      try {
        await exchangeCode(code, verifier, uri);
        resolve(true);
      } catch (e) {
        reject(e);
      }
    }).then((h) => (handle = h));
    void Browser.open({ url });
  });
}

/** Web only: call on startup to finish a redirect that just came back. */
export async function completeWebRedirect(): Promise<boolean> {
  if (platform !== 'web' || location.pathname !== CALLBACK_PATH) return false;
  const params = new URLSearchParams(location.search);
  const pending = sessionStorage.getItem(PENDING_KEY);
  sessionStorage.removeItem(PENDING_KEY);
  history.replaceState(null, '', '/'); // keep the code out of history
  const err = params.get('error_description') || params.get('error');
  if (err) {
    syncLog.error('Dropbox', 'auth', `Dropbox OAuth redirect error: ${err}`);
    throw new Error(err);
  }
  const code = params.get('code');
  if (!code || !pending) return false;
  const { verifier, state } = JSON.parse(pending) as { verifier: string; state: string };
  if (params.get('state') !== state) return false;
  await exchangeCode(code, verifier, redirectUri());
  return true;
}

/**
 * Sign in by code: Dropbox shows a code after you allow access, and you paste it here.
 * Needs no redirect URI set up anywhere, so it works on Android, Windows and the web alike.
 */
export async function startDropboxCode(): Promise<{ verifier: string }> {
  const { verifier, challenge } = await createPkce();
  syncLog.info('Dropbox', 'auth', 'Opening Dropbox authorization page (code flow, read+write scopes)');
  await openExternal(authorizeUrl(challenge, null, ''));
  return { verifier };
}

export async function finishDropboxCode(code: string, verifier: string): Promise<void> {
  await exchangeCode(code, verifier, null);
}

/**
 * Use the zero-config code flow by default whenever the user brought their own Dropbox app key
 * (avoids Redirect URI setup errors) or on Android without a verified App Link.
 */
export function prefersCodeSignIn(): boolean {
  if (cloudApps().dropbox?.trim()) return true;
  if (platform === 'capacitor') return !import.meta.env.VITE_WEB_ORIGIN;
  return false;
}

export async function openExternal(url: string): Promise<void> {
  if (platform === 'tauri') return (await import('@tauri-apps/plugin-opener')).openUrl(url);
  if (platform === 'capacitor') return (await import('@capacitor/browser')).Browser.open({ url });
  window.open(url, '_blank', 'noopener');
}
