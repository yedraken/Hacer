// Build-time configuration. AI providers and models live in ai/providers.ts.

// Dropbox app key (public; PKCE means no secret ships). Set in .env.
export const DROPBOX_APP_KEY: string = import.meta.env.VITE_DROPBOX_APP_KEY ?? '';
// Public web origin, used for the web and Android OAuth redirects.
export const WEB_ORIGIN: string = import.meta.env.VITE_WEB_ORIGIN ?? (typeof location !== 'undefined' ? location.origin : '');
// Must match the Rust loopback listener and the Dropbox app console.
export const TAURI_OAUTH_PORT = 53682;

export const SNACKBAR_MS = 4_000;
