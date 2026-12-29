// Hooks that only exist on native platforms (spec §5).
import { captureSweep } from './androidCaptures';
import { systemNotify } from '../adapters/notify';
import { platform } from '../adapters/platform';
import type { SpeechSession } from '../adapters/speech';
import { lengthOf, habitLetter, habitLine, habitTitle, isForToday, parseHabitRef, type ReminderItem, HABITS_PATH, addDaysStr, currentWeek, isDone, journalPath, parseHabits, parseJournal, isDeepWork, isQuickWin, isSnoozed, lockedTasks, nextOneThing, normalizeSpoken, thisWeekTasks, todayStr, topQuickWins, weekLabel, whenLabel, widgetSnapshot, type Task } from '../core';
import { localDb } from '../storage/db';
import type { Runtime } from './runtime';
import { settings } from './settings';
import { metasFromFiles, tasksFromFiles } from './taskService';
import { timerCommand } from './timers';

export type CaptureRequest = { mode: 'share'; text: string } | { mode: 'voice' } | { mode: 'text' } | { mode: 'ramble' };

async function captureAndConfirm(rt: Runtime, text: string, source: 'voice' | 'hotkey' | 'share') {
  const r = await rt.service.capture(source === 'voice' ? normalizeSpoken(text) : text, source, { snackbar: false });
  if (!r) return systemNotify("Didn't catch that");
  const t = await Promise.race([r.done, new Promise<null>((res) => setTimeout(() => res(null), 4000))]);
  await systemNotify(t ? `Task added: ${t.title} (${lengthOf(t)} min)` : 'Task saved · triaging…', { haptic: true });
}

/** Windows main window: tray, Ctrl+Shift+V hold-to-talk, tray completions, hotkey problems. */
export async function initTauriMain(rt: Runtime): Promise<void> {
  if (platform !== 'tauri') return;
  const [{ listen }, { invoke }] = await Promise.all([import('@tauri-apps/api/event'), import('@tauri-apps/api/core')]);

  // Spec §5: while Ctrl+Shift+V is held, record (Rust) and turn it into text on this PC (Vosk).
  const { windowsEngine } = await import('../adapters/speech');
  let pending: Promise<SpeechSession | null> | null = null;
  await listen<{ state: 'pressed' | 'released'; heldMs: number }>('voice-hold', async ({ payload }) => {
    if (payload.state === 'pressed') {
      pending = windowsEngine.start().catch((e) => {
        void import('../adapters/speech').then(({ voiceErrorMessage }) => systemNotify(voiceErrorMessage(e)));
        return null;
      });
      return;
    }
    const p = pending;
    pending = null;
    const session = p ? await p : null;
    if (!session) return;
    if (payload.heldMs < 400) {
      session.cancel();
      return void systemNotify('Hold to talk');
    }
    try {
      const text = await session.stop();
      if (!text.trim()) return void systemNotify("Didn't catch that");
      await captureAndConfirm(rt, text, 'voice');
    } catch (e) {
      const { voiceErrorMessage } = await import('../adapters/speech');
      await systemNotify(voiceErrorMessage(e));
    }
  });

  await listen<{ path: string }>('tray-complete', ({ payload }) => void rt.service.setStatus(payload.path, 'done', false));
  // Toast buttons (A11, A20): Done · Snooze · Tomorrow · Push undone to tomorrow · Open.
  await listen<{ action: string; path: string; digest: string }>('toast-action', ({ payload }) => void handleCommand(rt, payload.action, payload.path, payload.digest));
  await listen('open-focus', () => window.dispatchEvent(new CustomEvent('open-focus')));
  await listen<{ path: string }>('one-thing-done', ({ payload }) => void rt.service.setStatus(payload.path, 'done', false));
  await listen<{ path: string }>('one-thing-skip', ({ payload }) => void skipOne(payload.path));
  const applyAutostart = () => void invoke('set_autostart', { enabled: settings.get().autostart }).catch(() => {});
  applyAutostart();
  settings.subscribe(applyAutostart);
  await listen('open-settings', () => window.dispatchEvent(new CustomEvent('open-settings')));

  // Tray: top 3 quick wins; One Thing mini-window (A12.3), rebuilt on every change.
  localDb.files.subscribe(async (files) => {
    const tasks = tasksFromFiles(files);
    const items = topQuickWins(tasks).map((t) => ({ path: t.path, title: t.title.slice(0, 60), minutes: lengthOf(t) }));
    void invoke('set_tray_quick_wins', { items });
    const one = await oneThing(tasks, files);
    void invoke('set_one_thing', { path: one?.path ?? '', title: one?.title ?? 'Nothing for now', detail: one ? detailOf(one) : 'Capture something with Ctrl+Shift+Space' }).catch(() => {});
  });

  const hk = settings.get().hotkeys;
  await invoke('set_hotkeys', { quickAdd: hk.quickAdd, voice: hk.voice }).catch(() => {});
  const failures = await invoke<[string, string][]>('take_hotkey_failures').catch(() => [] as [string, string][]);
  if (failures.length) {
    await systemNotify(`${failures.map(([, s]) => s).join(' and ')} is taken by another app. Pick another in Settings.`);
    window.dispatchEvent(new CustomEvent('open-settings'));
  }
}

/** Android: share target, tile / launcher deep links, resume sync. */
export async function initAndroid(rt: Runtime, onCapture: (c: CaptureRequest) => void): Promise<void> {
  if (platform !== 'capacitor') return;
  const [{ App }, { SendIntent }] = await Promise.all([import('@capacitor/app'), import('send-intent')]);

  const handleUrl = (url: string | undefined) => {
    if (url?.startsWith('hacer://focus') || url?.startsWith('hacer://digest')) return void window.dispatchEvent(new CustomEvent('open-focus'));
    if (url?.startsWith('hacer://open?view=')) return void window.dispatchEvent(new CustomEvent('open-view', { detail: new URL(url).searchParams.get('view') }));
    if (url?.startsWith('hacer://task')) return void window.dispatchEvent(new CustomEvent('open-task', { detail: new URL(url).searchParams.get('path') }));
    if (!url?.startsWith('hacer://capture') && !url?.startsWith('smarttriage://capture')) return;
    const mode = new URL(url).searchParams.get('mode');
    if (mode === 'voice') onCapture({ mode: 'voice' });
    if (mode === 'ramble') onCapture({ mode: 'ramble' }); // Ramble widget: talk, AI sorts it
    if (mode === 'thought') window.dispatchEvent(new CustomEvent('quick-note')); // Ramble widget: private thought
    if (mode === 'text') onCapture({ mode: 'text' }); // widget "+" → quick-add modal
  };
  // A second intent can arrive while Capacitor is resolving the launch URL.
  let receivedUrl = false;
  await App.addListener('appUrlOpen', ({ url }) => {
    receivedUrl = true;
    handleUrl(url);
  });
  const launch = await App.getLaunchUrl();
  if (!receivedUrl) handleUrl(launch?.url);

  const checkShare = async () => {
    try {
      const r = await SendIntent.checkSendIntentReceived();
      const text = [r.description, r.title, r.url].find((s) => s && s.trim());
      if (text) {
        let decoded = text;
        try { decoded = decodeURIComponent(text); } catch { /* plain text can contain a literal % */ }
        onCapture({ mode: 'share', text: decoded });
      }
    } catch {
      /* no share */
    }
  };
  await checkShare();
  window.addEventListener('sendIntentReceived', () => void checkShare());
  // Sweep text captured natively (catchphrase service, quick-capture notification) into triage.
  const { TriageNative } = await import('../adapters/nativePlugin');
  const sweep = captureSweep(TriageNative, async (it) => {
    const text = it.source === 'voice' ? normalizeSpoken(it.text) : it.text;
    if (text.trim()) {
      const saved = await rt.service.capture(text, it.source, { nativeId: it.id });
      void saved?.done.catch(() => systemNotify('Saved. Check the Inbox for pending tasks.'));
    }
  }, () => void systemNotify('Quick capture interrupted. Reopen Hacer to retry.'));
  // Commands from notification buttons and the widget, made while the app was closed.
  const commands = async () => {
    const { items } = await TriageNative.drainCommands().catch(() => ({ items: [] as { type: string; path?: string; minutes?: number; at?: number }[] }));
    for (const c of items) await handleCommand(rt, c.type, c.path ?? '', '', c.minutes, c.at);
  };
  // Subscribe before reading the queue so a reply during startup cannot be missed.
  await TriageNative.addListener('capture', () => void sweep());
  await TriageNative.addListener('command', () => void commands());
  await sweep();
  await commands();
  await TriageNative.addListener('backgroundSync', () => {
    void sweep();
    void commands();
    if (settings.get().syncEvery !== -1) void rt.mirror.sync();
  });

  // Periodic WorkManager background sync & widget refresh follows sync settings.
  const applyBgSync = () => {
    const cur = settings.get();
    const mins = cur.syncEvery === -1 ? 0 : Math.max(15, cur.syncEvery === 0 ? 15 : Math.round(cur.syncEvery / 60));
    void TriageNative.scheduleBackgroundSync({ intervalMinutes: mins, wifiOnly: cur.syncWifiOnly }).catch(() => {});
  };
  applyBgSync();
  settings.subscribe(applyBgSync);

  // Keep the home-screen widget's snapshot fresh (spec §9: no cloud polling from the widget).
  let timer: ReturnType<typeof setTimeout> | null = null;
  localDb.files.subscribe((files) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      const tasks = tasksFromFiles(files).filter((t) => !isSnoozed(t));
      const snap = widgetSnapshot(tasks, metasFromFiles(files), settings.get().focusLimit);
      const one = await oneThing(tasks, files);
      // The native side builds digests and widget "Done" from this snapshot while the app is closed.
      const curW = currentWeek();
      const open = tasks.filter((t) => t.status !== 'done').map((t) => ({ path: t.path, title: t.title, due: t.due_date, week: t.due_week ?? null, time: t.due_time ?? null, minutes: lengthOf(t), urgency: t.urgency_score, quick: isQuickWin(t), deep: isDeepWork(t) }));
      const ranked = one ? [one, ...snap.actionable.map((a) => tasks.find((t) => t.title === a.title)).filter((t): t is Task => !!t && t.path !== one.path)] : [];
      // Ranked open tasks with paths and dates: the widget ticks, pushes and re-sorts after midnight on its own.
      const items = [
        ...tasks.filter((t) => t.status !== 'done' && !!t.due_date && t.due_date <= todayStr()),
        ...thisWeekTasks(tasks),
        ...snap.actionable.map((a) => tasks.find((t) => t.title === a.title && t.status !== 'done')).filter((t): t is Task => !!t),
      ]
        .filter((t, i, all) => all.findIndex((x) => x.path === t.path) === i)
        .concat(tasks.filter((t) => t.status !== 'done' && ((!!t.due_date && t.due_date > todayStr()) || (!t.due_date && !!t.due_week && t.due_week > curW))).sort((a, b) => ((a.due_date ?? a.due_week!) < (b.due_date ?? b.due_week!) ? -1 : 1)).slice(0, 20))
        .filter((t, i, all) => all.findIndex((x) => x.path === t.path) === i)
        .slice(0, 60)
        .map((t) => ({ path: t.path, title: t.title, minutes: lengthOf(t), project: t.project, quick: isQuickWin(t), due: t.due_date, week: t.due_week ?? null, time: whenLabel(t) || null }));
      // Progress widget: today's numbers, streak and habits.
      const today = todayStr();
      const doneOn = (t: Task) => (t.completed_at ? t.completed_at.slice(0, 10) : null);
      const doneToday = tasks.filter((t) => t.status === 'done' && doneOn(t) === today);
      const doneDays = new Set(tasks.filter((t) => t.status === 'done').map(doneOn).filter(Boolean));
      let streak = 0;
      for (let i = doneDays.has(today) ? 0 : 1; doneDays.has(addDaysStr(-i)); i++) streak++;
      const plannedOpen = tasks.filter((t) => t.status !== 'done' && !!t.due_date && t.due_date <= today && !isSnoozed(t));
      const habitsFile = files.find((f) => f.path.toLowerCase() === HABITS_PATH.toLowerCase() && !f.deleted);
      const habits = habitsFile ? parseHabits(habitsFile.content).filter((h) => h.days.includes(new Date().getDay())) : [];
      const jf = files.find((f) => f.path.toLowerCase() === journalPath(today).toLowerCase() && !f.deleted);
      const log = jf ? parseJournal(jf.path, jf.content) : null;
      const stats = {
        doneToday: doneToday.length,
        planned: doneToday.length + plannedOpen.length,
        minutesDone: doneToday.reduce((n, t) => n + lengthOf(t), 0),
        minutesLeft: plannedOpen.reduce((n, t) => n + lengthOf(t), 0),
        streak,
        habits: habits.filter((h) => isForToday(h)).slice(0, 6).map((h) => ({ icon: h.icon || habitLetter(h), name: h.name, done: isDone(h, log?.habits[h.id]) })),
        inbox: tasks.filter((t) => t.status !== 'done' && t.project === 'Inbox' && !t.due_date && !t.due_week).length,
      };
      const full = { ...snap, items, stats, today: todayStr(), currentWeek: curW, oneThing: ranked.slice(0, 5).map((t) => ({ path: t.path, title: t.title, detail: detailOf(t) })), open: open.slice(0, 300) };
      void TriageNative.updateWidget({ json: JSON.stringify(full) }).catch(() => {});
    }, 500);
  });

  // Persistent quick-capture notification follows the setting.
  let lastEnabled: boolean | undefined;
  const applyQuickCapture = () => {
    const enabled = settings.get().quickCaptureNotification;
    if (enabled === lastEnabled) return;
    lastEnabled = enabled;
    void TriageNative.setQuickCapture({ enabled }).catch(() => {
      if (enabled && settings.get().quickCaptureNotification) {
        void systemNotify('Quick capture couldn’t start. Check notification access and try again.');
      }
    });
  };
  applyQuickCapture();
  settings.subscribe(applyQuickCapture);

  await App.addListener('resume', () => {
    void sweep();
    void commands();
    if (settings.get().syncEvery !== -1) void rt.mirror.sync();
  });
  await App.addListener('pause', () => {
    if (settings.get().syncEvery !== -1) void rt.mirror.sync();
  });
}

export async function finishAndroidCapture(): Promise<void> {
  if (platform !== 'capacitor') return;
  const { SendIntent } = await import('send-intent');
  SendIntent.finish();
}

export { captureAndConfirm };

const detailOf = (t: Task) => [whenLabel(t), !t.due_date && t.due_week ? weekLabel(t.due_week)?.text : '', `${lengthOf(t)} min`, t.project !== 'Inbox' ? t.project : ''].filter(Boolean).join(' · ');

async function skipOne(path: string) {
  const k = `skipOne-${todayStr()}`;
  const list = (await localDb.kv.get<string[]>(k)) ?? [];
  await localDb.kv.set(k, [...new Set([...list, path])]);
}

/** A12.3: one selector shared by the widget, the Windows mini-window and Zen mode. */
export async function oneThing(tasks: Task[], files: Awaited<ReturnType<typeof localDb.files.all>>): Promise<Task | null> {
  const s = settings.get();
  const skippedOne = new Set((await localDb.kv.get<string[]>(`skipOne-${todayStr()}`)) ?? []);
  const ctx = s.activeContext && (!s.contextUntil || s.contextUntil > Date.now()) ? s.contexts.find((c) => c.name.toLowerCase() === s.activeContext!.toLowerCase()) ?? { name: s.activeContext, mutedProjects: [], mutedTags: [] } : null;
  return nextOneThing({ tasks, locked: lockedTasks(tasks, metasFromFiles(files)), limit: s.focusLimit, context: ctx, energyHours: s.energyHours, skippedOne });
}

/** Notification / toast / widget buttons. */
export async function handleCommand(rt: Runtime, type: string, path: string, digest: string, minutes?: number, when = Date.now()): Promise<void> {
  // Queued widget actions may be replayed after midnight, or hours after a snooze.
  const pressed = new Date(when);
  if (path.startsWith('timer:')) return timerCommand(rt, type, path, minutes || 10, when);
  // A habit's reminder: "Done" ticks it for the day it was for.
  const ref = parseHabitRef(path);
  if (ref) {
    const h = (await rt.service.habits()).find((x) => x.id === ref.id);
    if (!h) return;
    if (type === 'done') await rt.service.logHabit(h, { date: ref.date, value: h.kind === 'count' ? h.target : true });
    else if (type.startsWith('snooze') && platform !== 'capacitor') {
      // Android rings it again itself.
      const later: ReminderItem = { id: `habit-${h.id}`, path, title: habitTitle(h), body: habitLine(h) || 'Time for your habit', at: when + (type === 'snooze60' ? 60 : (minutes ?? 10)) * 60_000 };
      await localDb.kv.set('habitSnoozed', [...((await localDb.kv.get<ReminderItem[]>('habitSnoozed')) ?? []).filter((r) => r.path !== path), later]);
      window.dispatchEvent(new Event('hacer-rearm'));
    } else if (type === 'open') window.dispatchEvent(new CustomEvent('open-view', { detail: 'habits' }));
    return;
  }
  switch (type) {
    case 'done':
      if (path) await rt.service.setStatus(path, 'done', false);
      break;
    case 'snooze':
      if (path) await rt.service.snooze(path, minutes ?? 10, pressed);
      break;
    case 'moveTomorrow': {
      // Widget "Tmrw": the task itself moves to tomorrow (not just its reminder).
      if (path) await rt.service.update(path, { due_date: addDaysStr(1, pressed), snoozed_until: null }, { skipTodayCheck: true });
      break;
    }
    case 'reopen':
      if (path) await rt.service.setStatus(path, 'todo', false);
      break;
    case 'today':
      if (path) await rt.service.update(path, { due_date: todayStr(pressed), snoozed_until: null }, { skipTodayCheck: true });
      break;
    case 'snooze60':
      if (path) await rt.service.snooze(path, 60, pressed);
      break;
    case 'tomorrow':
      if (path) await rt.service.snooze(path, 'tomorrow', pressed);
      break;
    case 'skip':
      if (path) await skipOne(path);
      break;
    case 'pushUndone': {
      const left = tasksFromFiles(await localDb.files.all()).filter((t) => t.status !== 'done' && t.due_date === todayStr(pressed) && !t.recurrence);
      await rt.service.rollover(left.map((t) => t.path), 'tomorrow', pressed);
      break;
    }
    case 'backlog': {
      const left = tasksFromFiles(await localDb.files.all()).filter((t) => t.status !== 'done' && t.due_date === todayStr(pressed) && !t.recurrence);
      await rt.service.rollover(left.map((t) => t.path), 'backlog');
      break;
    }
    case 'open':
    default:
      if (digest) window.dispatchEvent(new CustomEvent('open-focus'));
      else if (path) window.dispatchEvent(new CustomEvent('open-task', { detail: path }));
  }
}
