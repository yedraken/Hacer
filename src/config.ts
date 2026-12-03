// Build-time configuration. AI providers and models live in ai/providers.ts.

// Dropbox app key (public; PKCE means no secret ships). Set in .env, or in Settings → Sync.
export const DROPBOX_APP_KEY: string = import.meta.env.VITE_DROPBOX_APP_KEY ?? '';

/**
 * Your own Dropbox / Google app IDs, entered in Settings → Sync when this build has none.
 * These are public client IDs (PKCE / installed-app flows), not secrets, so they live in localStorage.
 */
export interface CloudApps {
  dropbox?: string;
  googleWeb?: string;
  googleDesktop?: string;
  googleDesktopSecret?: string;
}
const CLOUD_APPS = 'hacer.cloudApps';
export function cloudApps(): CloudApps {
  try {
    return JSON.parse(localStorage.getItem(CLOUD_APPS) ?? '{}') as CloudApps;
  } catch {
    return {};
  }
}
export function setCloudApps(c: CloudApps): void {
  try {
    localStorage.setItem(CLOUD_APPS, JSON.stringify(c));
  } catch {
    /* private mode */
  }
}
export const dropboxAppKey = (): string => cloudApps().dropbox?.trim() || DROPBOX_APP_KEY;
// Public web origin, used for the web and Android OAuth redirects.
export const WEB_ORIGIN: string = import.meta.env.VITE_WEB_ORIGIN ?? (typeof location !== 'undefined' ? location.origin : '');
// Must match the Rust loopback listener and the Dropbox app console.
export const TAURI_OAUTH_PORT = 53682;

export const SNACKBAR_MS = 4_000;
