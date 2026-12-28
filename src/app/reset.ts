// Reset (round 3): settings only · this device · everything (including the cloud folder).
import { keyVault } from '../ai/keyVault';
import { platform } from '../adapters/platform';
import { DEVICE_SECRETS, secrets } from '../adapters/secrets';
import { eraseLocalDbs, localDb } from '../storage/db';
import { googleAuth } from '../sync/googleAuth';
import type { Runtime } from './runtime';
import { keptOnReset, type AppSettings } from './settings';

export async function resetSettings(): Promise<void> {
  await localDb.kv.set('settings', keptOnReset(await localDb.kv.get<Partial<AppSettings>>('settings')));
  location.reload();
}

/** Everything stored on this device. The cloud folder is untouched, so signing back in restores tasks. */
export async function resetDevice(rt: Runtime | null): Promise<void> {
  rt?.mirror.stop();
  await keyVault.clearAll().catch(() => {});
  await googleAuth.signOut().catch(() => {});
  // Every sign-in and passphrase, one by one: one that fails doesn't keep the rest.
  for (const name of DEVICE_SECRETS) await secrets.remove(name).catch(() => {});
  if (platform === 'capacitor') {
    const { TriageNative } = await import('../adapters/nativePlugin');
    await TriageNative.resetNative().catch(() => {});
  }
  if (platform === 'tauri') {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('set_autostart', { enabled: false }).catch(() => {});
  }
  try {
    localStorage.clear();
    sessionStorage.clear();
  } catch {
    /* ignore */
  }
  await eraseLocalDbs();
  location.reload();
}

/** Level 3: every file in the cloud folder, then this device. Reports progress; safe to run again. */
export async function eraseEverything(rt: Runtime, onProgress: (done: number, total: number) => void): Promise<{ failed: number }> {
  rt.mirror.stop();
  let failed = 0;
  if (await rt.cloud.isConnected()) {
    const { files } = await rt.cloud.list(null);
    let done = 0;
    for (const f of files) {
      try {
        await rt.cloud.remove(f.path);
      } catch {
        failed++;
      }
      onProgress(++done, files.length);
    }
  }
  if (!failed) await resetDevice(rt);
  return { failed };
}
