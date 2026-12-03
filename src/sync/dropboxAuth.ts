// Platform-specific Dropbox sign-in (spec §3.1 redirects).
import { TAURI_OAUTH_PORT, WEB_ORIGIN } from '../config';
import { platform } from '../adapters/platform';
import { authorizeUrl, createPkce, exchangeCode } from '../storage/dropbox';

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
  const code = params.get('code');
  if (!code || !pending) return false;
  const { verifier, state } = JSON.parse(pending) as { verifier: string; state: string };
  if (params.get('state') !== state) return false;
  await exchangeCode(code, verifier, redirectUri());
  return true;
}
