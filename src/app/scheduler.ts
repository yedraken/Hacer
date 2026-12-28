// Reminders (A20), digests (A11), the evening roll-over card (§5.1) and the Sunday Incubator pick (A18).
// Android: the lists are handed to native AlarmManager code, which fires them with the app closed and
// re-registers them after a reboot. Windows: the app lives in the tray (autostart), so timers run here and
// fire toasts with buttons through Rust. Web: only while a tab is open.
import { platform } from '../adapters/platform';
import { habitReminders, isDone, lockedTasks, openToday, parseHabitRef, pickResurrection, rolloverCandidates, todayStr, upcomingReminders, type ReminderItem } from '../core';
import { localDb } from '../storage/db';
import { cardStore } from './cards';
import { composeDigest } from './digest';
import { readBusy, externalBusy } from './calendarSync';
import type { Runtime } from './runtime';
import { settings, type Digest } from './settings';
import { startTimerAlarms } from './timerAlarms';
import { timerCommand } from './timers';
import { habitsFromFiles, incubatorFromFiles, logsFromFiles, metasFromFiles, reminderTasks, tasksFromFiles } from './taskService';

const HOUR = 3_600_000;

function nextDigestTimes(d: Digest, now: Date, horizonDays = 2): Date[] {
  if (!d.enabled) return [];
  const [h, m] = d.time.split(':').map(Number);
  const out: Date[] = [];
  for (let i = 0; i <= horizonDays; i++) {
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate() + i, h, m);
    if (at > now && d.days.includes(at.getDay())) out.push(at);
  }
  return out;
}

async function fired(key: string): Promise<boolean> {
  const set = new Set((await localDb.kv.get<string[]>('fired')) ?? []);
  if (set.has(key)) return true;
  set.add(key);
  await localDb.kv.set('fired', [...set].slice(-500));
  return false;
}

export function startScheduler(rt: Runtime): void {
  let timers: ReturnType<typeof setTimeout>[] = [];
  let debounce: ReturnType<typeof setTimeout> | null = null;

  const notify = async (o: { id: string; title: string; body: string; kind: 'reminder' | 'digest'; path?: string; digest?: Digest['type'] }) => {
    if (platform === 'tauri') {
      const { invoke } = await import('@tauri-apps/api/core');
      const rs = settings.get().reminders;
      await invoke('show_toast', { id: o.id, title: o.title, body: o.body, kind: o.kind, path: o.path ?? '', digest: o.digest ?? '', looping: o.kind === 'reminder' && rs.loopingSound, hide: rs.hideOnLockScreen }).catch(async () => {
        const n = await import('@tauri-apps/plugin-notification');
        n.sendNotification({ title: o.title, body: o.body });
      });
    } else if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      const n = new Notification(o.title, { body: o.body, tag: o.id, requireInteraction: o.kind === 'reminder' });
      n.onclick = () => {
        window.focus();
        window.dispatchEvent(new CustomEvent(o.kind === 'digest' ? 'open-focus' : 'open-task', { detail: o.path }));
        n.close();
      };
      if (o.kind === 'reminder' && navigator.vibrate) navigator.vibrate([400, 150, 200, 150, 400]);
    }
  };

  const rearm = async () => {
    timers.forEach(clearTimeout);
    timers = [];
    const now = new Date();
    const files = await localDb.files.all();
    const tasks = tasksFromFiles(files);
    const s = settings.get();
    const snoozed = ((await localDb.kv.get<ReminderItem[]>('habitSnoozed')) ?? []).filter((r) => r.at > now.getTime());
    const { habits, logs: journals } = habitsFromFiles(files);
    const habitItems = s.reminders.scope === 'off' ? [] : [...habitReminders(habits, journals, now), ...snoozed.filter((r) => { const ref = parseHabitRef(r.path); const h = ref && habits.find((x) => x.id === ref.id); return h && !isDone(h, journals.get(ref.date)?.habits[h.id]); })];
    const reminders = [...upcomingReminders(reminderTasks(files, s.reminders.scope, s.deviceId), now, { defaultBefore: s.reminders.defaultBefore, horizonMs: 8 * 24 * HOUR }), ...habitItems].sort((a, b) => a.at - b.at);

    const nagPaths = new Set(tasks.filter((t) => t.tags.includes('nag')).map((t) => t.path));
    if (platform === 'capacitor') {
      const { TriageNative } = await import('../adapters/nativePlugin');
      await TriageNative.scheduleReminders({ items: reminders.slice(0, 200).map((r) => ({ ...r, nag: nagPaths.has(r.path) })), insistent: s.reminders.insistent, hideOnLockScreen: s.reminders.hideOnLockScreen }).catch(() => {});
      await TriageNative.scheduleDigests({ digests: s.digests }).catch(() => {});
      // D32: "remind me when I'm here" tasks become geofences.
      const fences = tasks
        .filter((t) => t.status !== 'done' && t.tags.includes('remind-here'))
        .map((t) => {
          const c = (t.chips ?? []).find((x) => x.type === 'place');
          const m = c && /^geo:(-?[\d.]+),(-?[\d.]+)(?:\?.*?r=(\d+))?/.exec(c.uri);
          return m ? { id: t.id, path: t.path, title: t.title, lat: +m[1], lng: +m[2], radius: m[3] ? +m[3] : 150 } : null;
        })
        .filter((x): x is NonNullable<typeof x> => !!x)
        .slice(0, 90);
      await TriageNative.setGeofences({ items: fences }).catch(() => {});
    } else {
      for (const r of reminders) {
        const delay = r.at - Date.now();
        if (delay > 24 * HOUR) continue;
        timers.push(setTimeout(async () => {
          if (await fired(`r:${r.path}@${r.at}`)) return;
          if (platform === 'tauri' && nagPaths.has(r.path)) {
            const { invoke } = await import('@tauri-apps/api/core');
            if (await invoke('show_nag', { path: r.path, title: r.title, body: r.body }).then(() => true, () => false)) return;
          }
          await notify({ id: `r-${r.id}`, title: r.title, body: r.body, kind: 'reminder', path: r.path });
        }, Math.max(0, delay)));
      }
      for (const d of s.digests)
        for (const at of nextDigestTimes(d, now, 1)) {
          timers.push(setTimeout(async () => {
            if (await fired(`d:${d.id}@${todayStr()}`)) return;
            const f = await localDb.files.all();
            const all = tasksFromFiles(f);
            const busy = externalBusy(await readBusy(new Date(new Date().setHours(0, 0, 0, 0)), new Date(new Date().setHours(23, 59, 0, 0))), all);
            const c = composeDigest(d.type, all, logsFromFiles(f), busy, new Date(), lockedTasks(all, metasFromFiles(f)));
            await notify({ id: `d-${d.id}`, title: c.title, body: c.body, kind: 'digest', digest: d.type });
          }, at.getTime() - Date.now()));
        }
    }
    // Evening roll-over card and Sunday Incubator pick (in-app, every platform).
    const [rh, rm] = s.rolloverTime.split(':').map(Number);
    const rollAt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), rh, rm);
    // The evening plan asks the same question better, so there's only ever one of the two cards.
    const planned = async () => s.eveningPlan.on && ((await cardStore.all()).some((c) => c.id === `evening-${todayStr()}`) || !!(await localDb.kv.get<boolean>(`eveningDone-${todayStr()}`)));
    const evening = async () => {
      for (const c of await cardStore.all()) if (c.kind === 'evening' && c.date !== todayStr()) await cardStore.remove(c.id);
      if (!s.eveningPlan.on || (await planned())) return;
      const all = tasksFromFiles(await localDb.files.all());
      if (openToday(all, lockedTasks(all, metasFromFiles(files)), new Date()).length) await cardStore.add({ kind: 'evening', id: `evening-${todayStr()}`, date: todayStr() });
    };
    const [eh, em] = s.eveningPlan.time.split(':').map(Number);
    const planAt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), eh, em);
    if (now >= planAt) await evening();
    else timers.push(setTimeout(() => void evening(), planAt.getTime() - now.getTime()));
    const roll = async () => {
      if (await planned()) return;
      const left = rolloverCandidates(tasksFromFiles(await localDb.files.all()));
      if (left.length) await cardStore.add({ kind: 'rollover', id: `roll-${todayStr()}`, date: todayStr(), paths: left.map((t) => t.path) });
    };
    if (now >= rollAt) void roll();
    else timers.push(setTimeout(() => void roll(), rollAt.getTime() - now.getTime()));
    const [ih, im] = s.incubatorTime.split(':').map(Number);
    if (now.getDay() === s.incubatorDay && now.getHours() * 60 + now.getMinutes() >= ih * 60 + im) {
      const key = `incubator-${todayStr()}`;
      if (!(await localDb.kv.get<boolean>(key))) {
        const shown = (await localDb.kv.get<Record<string, number>>('incubatorShown')) ?? {};
        const picks = pickResurrection(incubatorFromFiles(files), shown);
        await localDb.kv.set('incubatorPicks', picks.map((t) => t.path));
        for (const t of picks) shown[t.path] = Date.now();
        await localDb.kv.set('incubatorShown', shown);
        await localDb.kv.set(key, true);
        if (picks.length) await notify({ id: 'incubator', title: 'Someday ideas', body: `Are any of these ready? ${picks.map((t) => t.title).join(' · ')}`, kind: 'digest', digest: 'weekly' });
      }
    }
    void tasks;
    timers.push(setTimeout(() => void rearm(), HOUR));
  };

  const schedule = () => {
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => void rearm(), 1500);
  };
  startTimerAlarms(async (o) => {
    if (platform === 'tauri') {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('show_toast', { id: o.id, title: o.title, body: o.body, kind: o.kind, path: o.path, digest: '', looping: o.looping, hide: o.hide }).catch(async () => (await import('@tauri-apps/plugin-notification')).sendNotification({ title: o.title, body: o.body }));
    } else if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      const n = new Notification(o.title, { body: o.body, tag: o.id, requireInteraction: o.kind === 'timer' });
      n.onclick = () => {
        window.focus();
        void timerCommand(rt, 'open', o.path, 0, Date.now());
        n.close();
      };
      if (o.kind === 'timer' && navigator.vibrate) navigator.vibrate([400, 150, 200, 150, 400]);
    }
  });
  localDb.files.subscribe(schedule);
  settings.subscribe(schedule);
  window.addEventListener('hacer-rearm', schedule);
  if (platform === 'web' && typeof Notification !== 'undefined' && Notification.permission === 'default') {
    // Asked on the first reminder the user sets (see TaskSheet), not on load.
  }
}
