// System-level confirmations for captures that happen outside the main window
// (Tauri voice hotkey, Android share/tile). In-app captures use the snackbar.
import { platform } from './platform';

export async function systemNotify(message: string, opts: { haptic?: boolean } = {}): Promise<void> {
  try {
    if (platform === 'tauri') {
      const n = await import('@tauri-apps/plugin-notification');
      let ok = await n.isPermissionGranted();
      if (!ok) ok = (await n.requestPermission()) === 'granted';
      if (ok) n.sendNotification({ title: 'Smart Triage', body: message });
      return;
    }
    if (platform === 'capacitor') {
      const [{ Toast }, { Haptics, ImpactStyle }] = await Promise.all([import('@capacitor/toast'), import('@capacitor/haptics')]);
      if (opts.haptic) await Haptics.impact({ style: ImpactStyle.Light });
      await Toast.show({ text: message, duration: 'short' });
    }
  } catch (e) {
    console.warn('notify failed', e);
  }
}
