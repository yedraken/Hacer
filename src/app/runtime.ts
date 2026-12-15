// Wires the local store, AI settings, task service and cloud mirror. One instance per window.
import { keyVault } from '../ai/keyVault';
import { platform } from '../adapters/platform';
import { localDb, migrateLegacyDb } from '../storage/db';
import { calendarPort, pullCalendarChanges } from './calendarSync';
import { startScheduler } from './scheduler';
import { DropboxAdapter } from '../storage/dropbox';
import { FileSyncAdapter } from '../storage/fileSync';
import { GitHubAdapter } from '../storage/github';
import { GoogleDriveAdapter } from '../storage/googleDrive';
import type { StorageAdapter } from '../storage/storageAdapter';
import { encryption } from '../sync/encryption';
import { Mirror, type SyncStatus } from '../sync/mirror';
import { startCalendarFeed } from './calendarFeed';
import { startConfigSync } from './configSync';
import { settings, type AppSettings } from './settings';
import { registerContexts } from '../core';
import { TaskService } from './taskService';

type Listener<T> = (v: T) => void;
function signal<T>(initial: T) {
  let v = initial;
  const ls = new Set<Listener<T>>();
  return {
    get: () => v,
    set: (n: T) => {
      v = n;
      ls.forEach((l) => l(n));
    },
    subscribe: (l: Listener<T>) => {
      ls.add(l);
      l(v);
      return () => void ls.delete(l);
    },
  };
}

export const syncStatus = signal<SyncStatus>('off');
export const remoteFolders = signal<string[]>([]);

/** Settings → Sync: change drive in place (no reload). The old drive stays signed in. */
export function adapterFor(p: AppSettings['syncProvider']): StorageAdapter {
  return p === 'gdrive' ? new GoogleDriveAdapter() : p === 'github' ? new GitHubAdapter() : p === 'file' ? new FileSyncAdapter() : new DropboxAdapter();
}

/** Mobile data on Android with "Wi-Fi only" on: hold sync until Wi-Fi. */
function onMobileData(): boolean {
  const c = (navigator as Navigator & { connection?: { type?: string } }).connection;
  return c?.type === 'cellular';
}

export async function switchCloud(rt: Runtime, p: AppSettings['syncProvider']): Promise<void> {
  if (settings.get().syncProvider === p) return;
  const next: StorageAdapter = adapterFor(p);
  await rt.mirror.switchAdapter(next);
  rt.cloud = next;
  encryption.reset();
  await settings.update({ syncProvider: p });
  if (await next.isConnected().catch(() => false)) void rt.mirror.start();
}

export interface Runtime {
  service: TaskService;
  mirror: Mirror;
  /** The cloud drive picked in Settings (Dropbox or Google Drive). */
  cloud: StorageAdapter;
}

let runtimePromise: Promise<Runtime> | null = null;

/** `secondary` windows (Tauri quick-add) save captures but leave triage and sync to the main window. */
export function getRuntime(opts: { secondary?: boolean } = {}): Promise<Runtime> {
  if (!runtimePromise) runtimePromise = boot(!!opts.secondary);
  return runtimePromise;
}

async function boot(secondary: boolean): Promise<Runtime> {
  if (!secondary) await migrateLegacyDb().catch((e) => console.warn('legacy db copy', e));
  await Promise.all([settings.load(), keyVault.load()]);
  const cloud: StorageAdapter = adapterFor(settings.get().syncProvider);
  let service: TaskService;
  const mirror: Mirror = new Mirror({
    adapter: cloud,
    codec: encryption,
    prepare: (): Promise<boolean> => encryption.prepare(mirror.adapter),
    files: localDb.files,
    kv: localDb.kv,
    useLongpoll: platform !== 'capacitor',
    allowed: () => !(settings.get().syncWifiOnly && onMobileData()),
    checkEvery: () => settings.get().syncEvery,
    sendAfter: () => settings.get().syncSendAfter,
    onDrop: async (text) => void (await service.capture(text, 'drop', { snackbar: false })),
    onStatus: syncStatus.set,
    onFolders: remoteFolders.set,
  });
  service = new TaskService(localDb, () => settings.get(), () => mirror.markDirty(), !secondary, () => encryption.state === 'unlocked' || encryption.state === 'locked');
  service.calendar = calendarPort;
  service.fetchAttachment = (p) => mirror.fetchFileNow(p);
  if (secondary) return { service, mirror, cloud };
  // D9: root project folders move under /Projects (also files that arrive from older versions).
  const tidy = async () => {
    await service.migrateLayout();
    await service.purgeBin();
    await service.applyExternalPipelines();
    await service.tidyDependencies();
    await service.autoArchive(settings.get().archiveDoneDays);
    await service.spawnEventTasks();
  };
  await tidy().catch((e) => console.warn('layout', e));

  // Spec §6: poll the drop folder on boot and on focus.
  // "Only when I tap Sync now" means exactly that: no syncing on focus or when leaving.
  const auto = () => settings.get().syncEvery !== -1;
  // The parser needs the user's own @contexts to keep them out of task titles.
  const syncContexts = () => registerContexts(settings.get().contexts);
  syncContexts();
  settings.subscribe(syncContexts);
  let lastCalPull = 0;
  const pullCal = () => {
    if (Date.now() - lastCalPull < 5 * 60_000) return;
    lastCalPull = Date.now();
    void service.allTasks().then((list) =>
      pullCalendarChanges(list, async (path, patch, note) => {
        await service.update(path, patch, { skipTodayCheck: true, history: { type: 'calendar', note } });
      }),
    );
  };
  const onFocus = () => {
    if (auto()) void mirror.sync();
    void service.retryWaiting();
    pullCal();
  };
  window.addEventListener('focus', onFocus);
  window.addEventListener('online', onFocus);
  // Wi-Fi only: start syncing again as soon as the phone is back on Wi-Fi.
  (navigator as Navigator & { connection?: EventTarget }).connection?.addEventListener?.('change', onFocus);
  // Windows: sync when the window is minimised, hidden to the tray or loses focus.
  if (platform === 'tauri')
    void import('@tauri-apps/api/window').then(({ getCurrentWindow }) =>
      getCurrentWindow().onFocusChanged(({ payload }: { payload: boolean }) => {
        if (!payload && auto()) void mirror.sync();
      }),
    );
  document.addEventListener('visibilitychange', () => (document.visibilityState === 'visible' ? onFocus() : auto() && void mirror.sync()));
  // New captures from other windows (quick-add popup) get triaged here.
  localDb.captures.subscribe((cs) => cs.length && void service.retryWaiting());
  keyVault.subscribe(() => void service.retryWaiting());
  settings.subscribe(() => void service.retryWaiting()); // e.g. a provider was just chosen

  void mirror.start();
  syncStatus.subscribe((st) => st === 'idle' && void tidy().catch(() => {}));
  const rt = { service, mirror, cloud };
  startConfigSync(localDb, () => mirror.markDirty());
  startCalendarFeed(rt);
  startScheduler(rt);
  encryption.subscribe((st) => st === 'unlocked' && void mirror.sync()); // resume after unlocking
  void service.retryWaiting();
  return rt;
}
