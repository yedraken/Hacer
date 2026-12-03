// Android back button (§6.2): closes, in order, whatever was opened last (sheet → task → project → tab).
// Only from Today with nothing open does back leave the app.
type Closer = () => void;
const stack: Closer[] = [];

/** Register something back can close. Returns the unregister function. */
export function pushBack(close: Closer): () => void {
  stack.push(close);
  return () => {
    const i = stack.lastIndexOf(close);
    if (i >= 0) stack.splice(i, 1);
  };
}

/** Returns true if something was closed. */
export function popBack(): boolean {
  const c = stack.pop();
  if (!c) return false;
  c();
  return true;
}

export async function initBackButton(onRoot: () => boolean): Promise<void> {
  const { platform } = await import('../adapters/platform');
  if (platform !== 'capacitor') return;
  const { App } = await import('@capacitor/app');
  await App.addListener('backButton', () => {
    if (popBack()) return;
    if (onRoot()) return; // e.g. went back to Today
    void App.exitApp();
  });
}
