// ---------- Sandbox (spec §8) ----------
// Kept outside both databases so the app knows which one to open before it opens it.
const SANDBOX_KEY = 'triage.sandbox';
export function isSandbox(): boolean {
  try {
    return localStorage.getItem(SANDBOX_KEY) === '1';
  } catch {
    return false;
  }
}
export function setSandbox(on: boolean): void {
  try {
    if (on) localStorage.setItem(SANDBOX_KEY, '1');
    else localStorage.removeItem(SANDBOX_KEY);
  } catch {
    /* storage unavailable */
  }
  location.reload();
}
