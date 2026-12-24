// Reset (round 3): settings only · this device · everything (including the cloud folder).
import { keyVault } from '../ai/keyVault';
import { platform } from '../adapters/platform';
import { SECRET_DROPBOX, secrets } from '../adapters/secrets';
import { zip } from '../core';
import { localDb } from '../storage/db';
import { googleAuth } from '../sync/googleAuth';
import type { Runtime } from './runtime';

export async function resetSettings(): Promise<void> {
  const keep = (await localDb.kv.get<{ deviceId?: string }>('settings'))?.deviceId;
  await localDb.kv.set('settings', keep ? { deviceId: keep } : {});
  location.reload();
}

/** Everything stored on this device. The cloud folder is untouched, so signing back in restores tasks. */
export async function resetDevice(rt: Runtime | null): Promise<void> {
  rt?.mirror.stop();
  await keyVault.clearAll().catch(() => {});
  await googleAuth.signOut().catch(() => {});
  await secrets.remove(SECRET_DROPBOX).catch(() => {});
  await secrets.remove('google_tokens').catch(() => {});
  await secrets.remove('private_notes_key').catch(() => {});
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
  await localDb.destroy();
  location.reload();
}

/** All local files (tasks, notes, history, journals, events, templates, settings files) as one .zip. */
export async function exportAll(): Promise<{ name: string; bytes: Uint8Array; count: number }> {
  const files = (await localDb.files.all()).filter((f) => !f.deleted);
  const date = new Date().toISOString().slice(0, 10);
  return { name: `Hacer export ${date}.zip`, bytes: zip(files.map((f) => ({ name: f.path, content: f.content, mtime: f.mtime }))), count: files.length };
}

export async function downloadExport(): Promise<number> {
  const { name, bytes, count } = await exportAll();
  if (platform === 'capacitor') {
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const { TriageNative } = await import('../adapters/nativePlugin');
    await TriageNative.shareFile({ name, mime: 'application/zip', content: btoa(bin), encoding: 'base64' });
  } else {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/zip' }));
    Object.assign(document.createElement('a'), { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
  return count;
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
