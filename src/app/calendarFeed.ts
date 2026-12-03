// Calendar export and the live calendar feed.
//   Export: a one-off .ics file (download on web/Windows, share sheet on Android).
//   Feed: /calendar.ics kept up to date in the cloud folder, with a public read-only link that
//   Google Calendar can subscribe to ("Other calendars → From URL"). Samsung Calendar shows it
//   through the same Google account. Calendar apps refresh subscriptions every few hours.
import { platform } from '../adapters/platform';
import { buildIcs, type Task } from '../core';
import { localDb, sandbox } from '../storage/db';
import { ConflictError } from '../storage/storageAdapter';
import { encryption } from '../sync/encryption';
import type { Runtime } from './runtime';
import { settings } from './settings';
import { tasksFromFiles } from './taskService';

export const FEED_PATH = '/calendar.ics';

export async function exportIcs(tasks: Task[], scope: 'events' | 'dated'): Promise<void> {
  const ics = buildIcs(tasks, { scope });
  const name = `triage-${new Date().toISOString().slice(0, 10)}.ics`;
  if (platform === 'capacitor') {
    const { TriageNative } = await import('../adapters/nativePlugin');
    await TriageNative.shareFile({ name, mime: 'text/calendar', content: ics });
    return;
  }
  const url = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5_000);
}

/** The feed is plain text: with encryption on it is only published if the user explicitly allowed it. */
export function feedBlocked(): boolean {
  const f = settings.get().calendarFeed;
  return encryption.state !== 'off' && encryption.state !== 'unknown' && !f.allowWhenEncrypted;
}

export function startCalendarFeed(rt: Runtime): void {
  if (sandbox) return;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;

  const publish = async () => {
    const f = settings.get().calendarFeed;
    if (!f.enabled || feedBlocked() || running || !(await rt.cloud.isConnected())) return;
    running = true;
    try {
      const ics = buildIcs(tasksFromFiles(await localDb.files.all()), { scope: f.scope });
      const prev = await localDb.kv.get<{ rev: string; body: string }>('feed');
      if (prev?.body === ics) return;
      let rev = prev?.rev ?? null;
      let result: { rev: string };
      try {
        result = await rt.cloud.upload(FEED_PATH, ics, rev);
      } catch (e) {
        if (!(e instanceof ConflictError)) throw e;
        rev = (await rt.cloud.download(FEED_PATH).catch(() => null))?.rev ?? null;
        result = await rt.cloud.upload(FEED_PATH, ics, rev);
      }
      await localDb.kv.set('feed', { rev: result.rev, body: ics });
      if (!settings.get().calendarFeed.url && rt.cloud.publicLink) {
        const url = await rt.cloud.publicLink(FEED_PATH);
        await settings.update({ calendarFeed: { ...settings.get().calendarFeed, url } });
      }
    } catch (e) {
      console.warn('calendar feed', e);
    } finally {
      running = false;
    }
  };
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void publish(), 3_000);
  };
  localDb.files.subscribe(schedule);
  settings.subscribe(schedule);
}

/** Turning the feed off deletes the file, which also kills the public link. */
export async function stopCalendarFeed(rt: Runtime): Promise<void> {
  await settings.update({ calendarFeed: { ...settings.get().calendarFeed, enabled: false, url: null } });
  await rt.cloud.remove(FEED_PATH).catch(() => {});
  await localDb.kv.del('feed');
}
