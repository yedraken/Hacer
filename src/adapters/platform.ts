export type Platform = 'tauri' | 'capacitor' | 'web';

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
    Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string };
  }
}

export function detectPlatform(): Platform {
  if (typeof window === 'undefined') return 'web';
  if (window.__TAURI_INTERNALS__) return 'tauri';
  if (window.Capacitor?.isNativePlatform?.()) return 'capacitor';
  return 'web';
}

export const platform: Platform = detectPlatform();

export function isOnline(): boolean {
  return typeof navigator === 'undefined' ? true : navigator.onLine;
}
