// The app shell (§6.2): Today · Inbox · Calendar · Projects · Review. Phone: bottom navigation and a
// round + button; desktop: the same tabs as a sidebar. Settings is a gear in the top bar.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { keyVault } from '../ai/keyVault';
import { initAndroid, initTauriMain, oneThing, type CaptureRequest } from '../app/nativeBridge';
import { settings } from '../app/settings';
import { logsFromFiles, metasFromFiles, tasksFromFiles } from '../app/taskService';
import { blockedPaths, isSnoozed, lockedTasks, overdueCount, parseHabitRef, zenShouldBeOn, type Screen, type Task, type Tool } from '../core';
import { HabitRow, HabitsView } from './Habits';
import { RolloverSheet } from './round3';
import { localDb } from '../storage/db';
import type { LocalFile, Slot } from '../storage/repo';
import { initBackButton, pushBack } from './backStack';
import { CalendarView } from './CalendarView';
import { CaptureScreen } from './CaptureScreen';
import { CaptureSheet } from './CaptureSheet';
import { Ctx, type AppCtx } from './ctx';
import { FocusOverlay, ZenOverlay } from './FocusMode';
import { useCaptures, useConfiguredProviders, useMediaQuery, useRuntime, useSettings, useSyncLog, useSyncStatus, useTheme } from './hooks';
import { BarChart3, CalendarDays, Cloud, CloudOff, Ear, Flame, FolderKanban, ICON, Inbox, Loader2, Lock, MoreHorizontal, PenLine, Plus, Search, Settings, Sparkles, Sun, Undo2 } from './icons';
import { InboxView } from './InboxView';
import { NoteEditor } from './NoteEditor';
import { OnTop } from './kit';
import { ProjectPage, ProjectsView } from './ProjectsView';
import { ReviewView } from './ReviewView';
import { SCREEN_LABEL } from './Customise';
import { SettingsPage } from './SettingsPage';
import { DelegateDialog, ShareDialog } from './share';
import { Snackbar } from './Snackbar';
import { TaskSheet } from './TaskSheet';
import { TodayView } from './TodayView';
import { TimerStrip } from './Timers';
import { Tour } from './Tour';
import { AssistantPanel, VoiceNoteSheet } from './Assistant';
import { PrivateNotesPage, QuickNote } from './PrivateNotes';
import { QuickFind } from './QuickFind';
import { UndoHistorySheet, undoEntry } from './UndoHistory';
import { undoHistory } from '../app/undoHistory';
import { ImportSheet, importFile } from './Spreadsheet';
import { assistant } from '../app/assistant';
import { privateNotes } from '../app/privateNotes';
import { useWake } from './useWake';

const PAPER = { ruled: 'paper', dotted: 'paper-dotted', plain: 'paper-plain' } as const;
type Tab = Screen;
const TAB_ICON: Record<Tab, typeof Sun> = { today: Sun, inbox: Inbox, calendar: CalendarDays, habits: Flame, projects: FolderKanban, review: BarChart3 };

function useFiles(): LocalFile[] | null {
  const [files, setFiles] = useState<LocalFile[] | null>(null);
  useEffect(() => localDb.files.subscribe(setFiles), []);
  return files;
}

export function App() {
  const rt = useRuntime();
  const files = useFiles();
  const s = useSettings();
  const sync = useSyncStatus();
  const { lastError: syncErr } = useSyncLog();
  const captures = useCaptures();
  const configured = useConfiguredProviders();
  const wide = useMediaQuery('(min-width: 900px)');
  const [tab, setTab] = useState<Tab>('today');
  const [task, setTask] = useState<Task | null>(null);
  const [project, setProject] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [delegating, setDelegating] = useState<{ t: Task; step?: number } | null>(null);
  const [sharing, setSharing] = useState<Task | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [adding, setAdding] = useState<null | { voice?: boolean; slot?: Slot }>(null);
  const [focus, setFocus] = useState(false);
  const [capture, setCapture] = useState<CaptureRequest | null>(null);
  const [zenOn, setZenOn] = useState(false);
  const [zenDismissed, setZenDismissed] = useState(false);
  const [zenTask, setZenTask] = useState<Task | null>(null);
  const [tour, setTour] = useState(false);
  useTheme(s.theme);
  const hearing = useWake(rt, s.wake);
  const [more, setMore] = useState(false);
  const tabRef = useRef(tab);
  tabRef.current = tab;

  const [tick, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 60_000); // snoozed tasks wake on time
    return () => clearInterval(t);
  }, []);
  const allTasks = useMemo(() => (files ? tasksFromFiles(files) : []), [files]);
  // S22: snoozed tasks are hidden everywhere until their time.
  const tasks = useMemo(() => allTasks.filter((t) => !isSnoozed(t)), [allTasks, tick]);
  const [rollover, setRollover] = useState<string[] | null>(null);
  // S32 / S33
  const [assistantOpen, setAssistantOpen] = useState<null | 'chat' | 'voice'>(null);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  const [quickNote, setQuickNote] = useState<null | { path: string | null }>(null);
  const [privateOpen, setPrivateOpen] = useState(false);
  const [find, setFind] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [importing, setImporting] = useState<{ name: string; rows: string[][] } | null>(null);
  const [dropping, setDropping] = useState(false);
  const [settingsGroup, setSettingsGroup] = useState<string | undefined>(undefined);
  const metas = useMemo(() => (files ? metasFromFiles(files) : {}), [files]);
  const logs = useMemo(() => (files ? logsFromFiles(files) : new Map()), [files]);
  const locked = useMemo(() => new Set([...lockedTasks(tasks, metas), ...blockedPaths(allTasks)]), [tasks, allTasks, metas]);
  const hasAi = !!s.ai.triageProvider && configured.includes(s.ai.triageProvider) && keyVault.has(s.ai.triageProvider) && s.sorting !== 'offline-only';

  const openTask = useCallback((t: Task | string) => setTask(typeof t === 'string' ? (tasks.find((x) => x.path === t || x.id === t) ?? null) : t), [tasks]);

  useEffect(() => {
    if (!rt) return;
    setTab(settings.get().layout.start); // Settings → Make it yours
    void initTauriMain(rt);
    void initAndroid(rt, setCapture);
    void initBackButton(() => {
      const home = settings.get().layout.start;
      if (tabRef.current !== home) {
        setTab(home);
        return true;
      }
      return false;
    });
    const on = (name: string, fn: (e: Event) => void) => {
      window.addEventListener(name, fn);
      return () => window.removeEventListener(name, fn);
    };
    const offs = [
      on('open-settings', (e) => {
        // The assistant can open a section (signing in to sync, choosing a calendar…).
        const group = (e as CustomEvent<string | undefined>).detail;
        if (group) {
          setAssistantOpen(null);
          setSettingsGroup(group);
        }
        setShowSettings(true);
      }),
      on('open-focus', () => {
        // In the evening a notification leads to the plan waiting on Today, not the morning briefing.
        const { on: planOn, time } = settings.get().eveningPlan;
        const d = new Date();
        if (planOn && `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` >= time) setTab('today');
        else setFocus(true);
      }),
      on('open-task', (e) => {
        const p = (e as CustomEvent<string>).detail;
        if (typeof p === 'string' && parseHabitRef(p)) return setTab('habits');
        void rt.service.get(p).then((t) => t && setTask(t));
      }),
      on('start-tour', () => (setShowSettings(false), setSettingsGroup(undefined), setTour(true))), // started from Settings, which would cover it
      on('new-task', (e) => setAdding({ slot: (e as CustomEvent<Slot | undefined>).detail ?? undefined })),
      on('open-assistant', () => setAssistantOpen('chat')),
      on('quick-note', () => setQuickNote({ path: null })),
      on('open-history', () => setHistoryOpen(true)),
      on('open-find', (e) => setFind((e as CustomEvent<string>).detail ?? '')),
      on('open-view', (e) => {
        const v = (e as CustomEvent<string>).detail;
        if (v === 'today' || v === 'inbox' || v === 'calendar' || v === 'habits' || v === 'projects' || v === 'review') setTab(v);
      }),
      on('import-rows', (e) => setImporting((e as CustomEvent<{ name: string; rows: string[][] }>).detail)),
      on('voice-transcript', (e) => void assistant.addVoice((e as CustomEvent<string>).detail)),
      on('keydown', (e) => {
        const k = e as KeyboardEvent;
        // S33: Ctrl+/ summons the assistant over any view; Alt+N opens a private quick note.
        if (k.key === '/' && (k.ctrlKey || k.metaKey)) {
          k.preventDefault();
          setAssistantOpen((o) => (o ? null : 'chat'));
          return;
        }
        // Ctrl+Z (outside text fields): undo the latest change, even after the snackbar is gone.
        if ((k.ctrlKey || k.metaKey) && !k.shiftKey && (k.key === 'z' || k.key === 'Z') && !(k.target as HTMLElement).closest('input,textarea,select,[contenteditable=true]')) {
          const last = undoHistory.entries().find((e) => !e.undone && !e.undoOf);
          if (last) {
            k.preventDefault();
            void undoEntry(rt.service, last);
          }
          return;
        }
        // Quick Find: Ctrl+K / Ctrl+F, or "/" — and on a keyboard, just start typing.
        const typing = (k.target as HTMLElement).closest('input,textarea,select,[contenteditable=true]');
        const overlay = document.querySelector('dialog[open],[role=dialog]');
        if ((k.ctrlKey || k.metaKey) && !k.altKey && (k.key === 'k' || k.key === 'K' || k.key === 'f' || k.key === 'F')) {
          if (overlay && !(overlay as HTMLElement).dataset.testid?.startsWith('quick-find')) return;
          k.preventDefault();
          setFind((f) => (f === null ? '' : f));
          return;
        }
        if (!typing && !overlay && !k.ctrlKey && !k.metaKey && !k.altKey && k.key.length === 1 && k.key !== 'n' && k.key !== 'N' && k.key !== ' ' && matchMedia('(pointer: fine)').matches) {
          k.preventDefault();
          setFind(k.key === '/' ? '' : k.key);
          return;
        }
        if (k.altKey && !k.ctrlKey && (k.key === 'n' || k.key === 'N' || k.code === 'KeyN')) {
          k.preventDefault();
          setQuickNote({ path: null });
          return;
        }
        if (k.key === 'n' && !(k.target as HTMLElement).closest('input,textarea,select') && !k.metaKey && !k.ctrlKey) {
          k.preventDefault();
          setAdding({});
        }
      }),
    ];
    privateNotes.attach(rt.service);
    assistant.attach(rt.service, (id) => setVoiceNote(id));
    if (!settings.get().tourDone) setTour(true);
    // S23: once a day, after the first sync attempt, so another device's run is seen first.
    const roll = () =>
      void rt.service.runRollover(settings.get().rolloverMode).then(async (paths) => {
        const key = `rollSeen-${new Date().toDateString()}`;
        if (paths.length && !(await localDb.kv.get<boolean>(key))) {
          await localDb.kv.set(key, true);
          setRollover(paths);
        }
      });
    const rollT = setTimeout(roll, 4000);
    const rollI = setInterval(roll, 15 * 60_000);
    offs.push(() => (clearTimeout(rollT), clearInterval(rollI)));
    return () => offs.forEach((f) => f());
  }, [rt]);

  // A17: Zen mode when overdue + unsorted passes the threshold (hysteresis keeps it from flickering).
  useEffect(() => {
    if (!files || s.zen.mode === 'off' || zenDismissed) return;
    const firstMinutes = Date.now() - ((window as unknown as { __hacerBoot?: number }).__hacerBoot ?? Date.now()) < 10 * 60_000 && sync === 'syncing';
    const pressure = overdueCount(tasks) + captures.length;
    const next = !firstMinutes && zenShouldBeOn(pressure, zenOn, s.zen.threshold);
    if (next && !zenOn && s.zen.mode === 'ask' && !confirm(`${pressure} things are overdue or unsorted. Switch to Zen mode and see just one?`)) return setZenDismissed(true);
    if (next !== zenOn) setZenOn(next);
    if (next) void oneThing(tasks, files).then(setZenTask);
  }, [files, tasks, captures.length, s.zen, zenOn, zenDismissed, sync]);

  // A12.1: switch context from the current Wi-Fi (foreground only, D13).
  useEffect(() => {
    if (!Object.keys(s.wifiContexts).length) return;
    const check = async () => {
      const { platform } = await import('../adapters/platform');
      if (platform !== 'capacitor') return;
      const { TriageNative } = await import('../adapters/nativePlugin');
      const { ssid } = await TriageNative.wifiName().catch(() => ({ ssid: null }));
      const ctx = ssid ? s.wifiContexts[ssid] : null;
      const cur = settings.get();
      if (ctx && cur.activeContext !== ctx && !(cur.contextUntil && cur.contextUntil > Date.now())) void settings.update({ activeContext: ctx, contextUntil: null });
    };
    void check();
    document.addEventListener('visibilitychange', check);
    return () => document.removeEventListener('visibilitychange', check);
  }, [s.wifiContexts]);

  useEffect(() => (project ? pushBack(() => setProject(null)) : undefined), [project]);
  useEffect(() => {
    const onOpenTask = (e: Event) => {
      const path = (e as CustomEvent<{ path?: string }>).detail?.path;
      if (path) openTask(path);
    };
    window.addEventListener('open-task', onOpenTask);
    return () => window.removeEventListener('open-task', onOpenTask);
  }, [allTasks]);

  if (capture && rt) return <CaptureScreen request={capture} rt={rt} onDone={() => setCapture(null)} />;
  if (!rt || !files)
    return (
      <div className={`${PAPER[s.paper]} grid min-h-dvh place-items-center text-pencil`}>
        <p>Opening your notebook…</p>
      </div>
    );

  const ctx: AppCtx = {
    rt,
    s,
    files,
    tasks,
    metas,
    logs,
    locked,
    allTasks,
    hasAi,
    openTask,
    delegate: (t, step) => setDelegating({ t, step }),
    share: setSharing,
    openProject: setProject,
    openNote: setNote,
    openSettings: (group) => {
      setAssistantOpen(null);
      setSettingsGroup(group);
      setShowSettings(true);
    },
  };
  const today = new Date();
  const todayYmd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const counts: Partial<Record<Tab, number>> = {
    today: tasks.filter((t) => t.status !== 'done' && t.due_date && t.due_date <= todayYmd).length,
    inbox: tasks.filter((t) => t.status !== 'done' && t.project === 'Inbox' && !t.due_date).length + captures.length,
  };
  const projectNames = [...new Set(tasks.filter((t) => t.status !== 'done' && t.project !== 'Inbox').map((t) => t.project))].sort();
  const syncLabel =
    (sync === 'error' || sync === 'offline') && syncErr
      ? `Sync problem: ${syncErr.message}`
      : { off: 'Not syncing', syncing: 'Syncing', idle: 'Synced', offline: 'Offline', error: 'Sync problem', locked: 'Sync paused: enter your passphrase', waiting: 'Waiting for Wi-Fi' }[sync];
  const title = SCREEN_LABEL[tab];
  const { layout } = s;
  const habitsOn = !layout.hiddenToday.includes('habits');
  const tool = (x: Tool) => !layout.hiddenTools.includes(x);
  const screens = layout.screens.filter((x) => !layout.hiddenScreens.includes(x));
  const tucked = layout.screens.filter((x) => layout.hiddenScreens.includes(x));

  const nav = (
    <nav aria-label="Main" className={wide ? 'flex flex-col gap-1' : 'flex'}>
      {screens.map((id) => { const Icon = TAB_ICON[id]; const label = SCREEN_LABEL[id]; return (
        <button
          key={id}
          type="button"
          aria-current={tab === id ? 'page' : undefined}
          data-testid={`tab-${id}`}
          onClick={() => setTab(id)}
          className={wide ? `flex min-h-11 items-center gap-3 rounded-lg px-3 text-[15px] ${tab === id ? 'bg-card font-semibold text-ink shadow-sm ring-1 ring-rule' : 'text-ink-soft hover:bg-card/70'}` : `flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] ${tab === id ? 'font-semibold text-ink' : 'text-pencil'}`}
        >
          <Icon {...ICON} size={wide ? 19 : 22} />
          {label}
          {wide && !!counts[id] && <span className="ml-auto text-[13px] tabular-nums text-pencil">{counts[id]}</span>}
        </button>
      ); })}
      {tucked.length > 0 && (
        <button
          type="button"
          data-testid="tab-more"
          aria-expanded={more}
          onClick={() => setMore(!more)}
          className={wide ? `flex min-h-11 items-center gap-3 rounded-lg px-3 text-[15px] ${tucked.includes(tab) ? 'font-semibold text-ink' : 'text-pencil'} hover:bg-card/70` : `flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] ${tucked.includes(tab) ? 'font-semibold text-ink' : 'text-pencil'}`}
        >
          <MoreHorizontal {...ICON} size={wide ? 19 : 22} />
          More
        </button>
      )}
    </nav>
  );

  const moreList = more && (
    <div className={wide ? 'flex flex-col' : 'fixed inset-x-3 z-40 rounded-xl border border-rule bg-card p-2 shadow-2xl'} style={wide ? undefined : { bottom: 'calc(4.5rem + env(safe-area-inset-bottom))' }} data-testid="more-screens">
      {tucked.map((id) => {
        const Icon = TAB_ICON[id];
        return (
          <button key={id} type="button" data-testid={`tab-${id}`} className={`flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-[15px] hover:bg-paper-2 ${tab === id ? 'font-semibold text-ink' : 'text-ink-soft'}`} onClick={() => (setTab(id), !wide && setMore(false))}>
            <Icon {...ICON} size={19} /> {SCREEN_LABEL[id]}
            {!!counts[id] && <span className="ml-auto text-[13px] tabular-nums text-pencil">{counts[id]}</span>}
          </button>
        );
      })}
      <button type="button" className="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-[14px] text-pencil hover:bg-paper-2" onClick={() => (setMore(false), setSettingsGroup('customise'), setShowSettings(true))}>
        Choose what shows
      </button>
    </div>
  );

  return (
    <Ctx.Provider value={ctx}>
      <div
        className={`${PAPER[s.paper]} min-h-dvh text-ink`}
        data-paper={s.paper}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          setDropping(true);
        }}
        onDragLeave={(e) => e.currentTarget === e.target && setDropping(false)}
        onDrop={(e) => {
          const f = e.dataTransfer.files?.[0];
          setDropping(false);
          if (!f) return;
          e.preventDefault();
          if (/\.(csv|tsv|txt)$/i.test(f.name) || /csv|tab-separated/.test(f.type)) void importFile(f);
        }}
      >
        {dropping && (
          <div className="pointer-events-none fixed inset-3 z-[60] grid place-items-center rounded-3xl border-4 border-dashed border-ink/50 bg-paper/80 text-[20px] font-medium text-ink">Drop a CSV to import tasks</div>
        )}
        {wide ? (
          <div className="grid min-h-dvh grid-cols-[16rem_minmax(0,1fr)]">
            <aside className="sticky top-0 flex h-dvh flex-col gap-3 border-r border-rule bg-paper-2/70 px-3 py-4 backdrop-blur">
              <p className="px-3 pb-1 font-hand text-[34px] font-bold leading-none text-ink">Hacer</p>
              <button type="button" className="flex min-h-11 items-center gap-2 rounded-lg bg-ink px-3 text-[15px] font-medium text-paper shadow-sm" onClick={() => setAdding({})} data-testid="add-task">
                <Plus {...ICON} size={18} /> New task <kbd className="ml-auto rounded border border-paper/30 px-1.5 text-[11px] opacity-80">N</kbd>
              </button>
              {tool('search') && (
                <button type="button" className="flex min-h-11 items-center gap-2 rounded-lg border border-rule bg-card px-3 text-[15px] text-pencil hover:border-ink" onClick={() => setFind('')} data-testid="open-find">
                  <Search {...ICON} size={18} /> Search <kbd className="ml-auto rounded border border-rule px-1.5 text-[11px]">Ctrl K</kbd>
                </button>
              )}
              {nav}
              {moreList}
              <div className="flex flex-col">
                {tool('assistant') && (
                  <button type="button" className="flex min-h-11 items-center gap-3 rounded-lg px-3 text-[15px] text-ink-soft hover:bg-card/70" onClick={() => setAssistantOpen('chat')} data-testid="open-assistant">
                    <Sparkles {...ICON} size={18} /> Assistant <kbd className="ml-auto rounded border border-rule px-1.5 text-[11px] text-pencil">Ctrl /</kbd>
                  </button>
                )}
                {tool('notes') && (
                  <button type="button" className="flex min-h-11 items-center gap-3 rounded-lg px-3 text-[15px] text-ink-soft hover:bg-card/70" onClick={() => setQuickNote({ path: null })} data-testid="open-quick-note">
                    <PenLine {...ICON} size={18} /> Quick note <kbd className="ml-auto rounded border border-rule px-1.5 text-[11px] text-pencil">Alt N</kbd>
                  </button>
                )}
                {tool('notes') && (
                  <button type="button" className="flex min-h-11 items-center gap-3 rounded-lg px-3 text-[15px] text-ink-soft hover:bg-card/70" onClick={() => setPrivateOpen(true)} data-testid="open-private-notes">
                    <Lock {...ICON} size={18} /> Private notes
                  </button>
                )}
                {tool('history') && (
                  <button type="button" className="flex min-h-11 items-center gap-3 rounded-lg px-3 text-[15px] text-ink-soft hover:bg-card/70" onClick={() => setHistoryOpen(true)} data-testid="open-history">
                    <Undo2 {...ICON} size={18} /> Undo history <kbd className="ml-auto rounded border border-rule px-1.5 text-[11px] text-pencil">Ctrl Z</kbd>
                  </button>
                )}
              </div>
              {projectNames.length > 0 && tool('projects') && (
                <div className="mt-2 min-h-0 flex-1 overflow-y-auto">
                  <p className="px-3 pb-1 text-[12px] font-semibold uppercase tracking-wide text-pencil">Projects</p>
                  {projectNames.map((p) => (
                    <button key={p} type="button" className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 text-left text-[14px] text-ink-soft hover:bg-card/70" onClick={() => setProject(p)}>
                      <span className="size-2 shrink-0 rounded-full bg-pencil/60" />
                      <span className="truncate">{p}</span>
                      <span className="ml-auto text-[12px] tabular-nums text-pencil">{tasks.filter((t) => t.project === p && t.status !== 'done').length}</span>
                    </button>
                  ))}
                </div>
              )}
              <div className="mt-auto flex items-center gap-1 border-t border-rule pt-3">
                <button type="button" onClick={() => setShowSettings(true)} data-testid="open-settings" className="flex min-h-11 flex-1 items-center gap-2 rounded-lg px-3 text-[14px] text-ink-soft hover:bg-card/70">
                  <Settings {...ICON} size={18} /> Settings
                </button>
                {s.wake.enabled && (
                  <span className={`grid size-11 place-items-center ${hearing ? 'text-pen-red' : 'text-pencil'}`} title={`Listening for “${s.wake.phrase}”`}>
                    <Ear {...ICON} size={18} />
                  </span>
                )}
                <button type="button" onClick={() => (setSettingsGroup('sync'), setShowSettings(true))} className={`grid size-11 place-items-center rounded-lg hover:bg-card/70 ${sync === 'locked' || sync === 'error' ? 'text-pen-red' : 'text-pencil'}`} title={syncLabel} aria-label={syncLabel} data-testid="sync-status">
                  {sync === 'syncing' ? <Loader2 {...ICON} size={18} className="animate-spin" /> : sync === 'idle' ? <Cloud {...ICON} size={18} /> : sync === 'locked' ? <Lock {...ICON} size={18} /> : <CloudOff {...ICON} size={18} />}
                </button>
              </div>
            </aside>
            <div className="min-w-0">
              <header className="sticky top-0 z-20 border-b border-rule bg-paper/90 backdrop-blur">
                <div className="mx-auto flex min-h-16 max-w-6xl items-end gap-3 px-10 pb-3 pt-5">
                  <h1 className="text-[26px] font-semibold leading-none text-ink">{title}</h1>
                  {tab === 'today' && <span className="pb-0.5 text-[15px] text-pencil">{today.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}</span>}
                </div>
              </header>
              <main className="mx-auto max-w-6xl px-10 pb-16 pt-6">
                <TimerStrip />
              {tab === 'today' ? <TodayView /> : tab === 'inbox' ? <InboxView /> : tab === 'calendar' ? <CalendarView /> : tab === 'habits' ? <HabitsView /> : tab === 'projects' ? <ProjectsView /> : <ReviewView />}
              </main>
            </div>
          </div>
        ) : (
          <div className="min-w-0">
            <header className="sticky top-0 z-20 flex min-h-14 items-center gap-1 border-b border-rule bg-paper/95 px-3 backdrop-blur" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
              <h1 className="min-w-0 flex-1 truncate text-[22px] font-semibold text-ink">{tab === 'today' ? <span className="font-hand text-[30px] font-bold">Hacer</span> : title}</h1>
              {s.wake.enabled && (
                <span className={`grid size-12 place-items-center ${hearing ? 'text-pen-red' : 'text-pencil'}`} title={`Listening for “${s.wake.phrase}”`} aria-label={`Listening for “${s.wake.phrase}”`}>
                  <Ear {...ICON} />
                </span>
              )}
              {sync !== 'off' && (
                <button type="button" onClick={() => (setSettingsGroup('sync'), setShowSettings(true))} data-testid="sync-status" className={`grid size-12 place-items-center rounded-full ${sync === 'locked' || sync === 'error' ? 'text-pen-red' : 'text-pencil'}`} title={syncLabel} aria-label={syncLabel}>
                  {sync === 'syncing' ? <Loader2 {...ICON} className="animate-spin" /> : sync === 'idle' ? <Cloud {...ICON} /> : sync === 'locked' ? <Lock {...ICON} /> : <CloudOff {...ICON} />}
                </button>
              )}
              {tool('search') && (
                <button type="button" aria-label="Search" data-testid="open-find" className="grid size-12 place-items-center rounded-full text-ink hover:bg-paper-2" onClick={() => setFind('')}>
                  <Search {...ICON} />
                </button>
              )}
              {tool('assistant') && (
                <button type="button" aria-label="Assistant" data-testid="open-assistant" className="grid size-12 place-items-center rounded-full text-ink hover:bg-paper-2" onClick={() => setAssistantOpen('chat')}>
                  <Sparkles {...ICON} />
                </button>
              )}
              <button type="button" aria-label="Settings" data-testid="open-settings" className="grid size-12 place-items-center rounded-full text-ink hover:bg-paper-2" onClick={() => setShowSettings(true)}>
                <Settings {...ICON} />
              </button>
            </header>
            <main className={`px-3 pt-3 ${tab === 'today' ? 'pb-60' : 'pb-36'}`}>
              <TimerStrip />
              {tab === 'today' ? <TodayView /> : tab === 'inbox' ? <InboxView /> : tab === 'calendar' ? <CalendarView /> : tab === 'habits' ? <HabitsView /> : tab === 'projects' ? <ProjectsView /> : <ReviewView />}
            </main>
          </div>
        )}
        {!wide && (
          <>
            {tool('notes') && (
              <button
                type="button"
                aria-label="Quick private note"
                data-testid="quick-note-fab"
                className="fixed right-6 z-30 grid size-12 place-items-center rounded-full border border-rule bg-card text-ink shadow-md transition-opacity active:scale-95 [[data-batch-active]_&]:pointer-events-none [[data-batch-active]_&]:opacity-0"
                style={{ bottom: `calc(${tab === 'today' && habitsOn ? '15rem' : '9.5rem'} + env(safe-area-inset-bottom))` }}
                onClick={() => setQuickNote({ path: null })}
                onContextMenu={(e) => (e.preventDefault(), setPrivateOpen(true))}
              >
                <PenLine {...ICON} />
              </button>
            )}
            <button
              type="button"
              aria-label="New task (hold to talk)"
              data-testid="add-task"
              className="fixed right-4 z-30 grid size-16 place-items-center rounded-full bg-ink text-paper shadow-lg transition-opacity active:scale-95 [[data-batch-active]_&]:pointer-events-none [[data-batch-active]_&]:opacity-0"
              style={{ bottom: `calc(${tab === 'today' && habitsOn ? '10rem' : '4.5rem'} + env(safe-area-inset-bottom))` }}
              onClick={() => setAdding({})}
              onContextMenu={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                const t = setTimeout(() => setAdding({ voice: true }), 450);
                const up = () => clearTimeout(t);
                e.currentTarget.addEventListener('pointerup', up, { once: true });
                e.currentTarget.addEventListener('pointerleave', up, { once: true });
              }}
            >
              <Plus {...ICON} size={28} />
            </button>
            {more && <div className="fixed inset-0 z-30" onClick={() => setMore(false)} />}
            {moreList}
            <div className="fixed inset-x-0 bottom-0 z-30 border-t border-rule bg-paper/95 backdrop-blur" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
              {tab === 'today' && habitsOn && <HabitRow pinned />}
              {nav}
            </div>
          </>
        )}
        <Snackbar />
        {assistantOpen && <AssistantPanel tab={assistantOpen} onClose={() => setAssistantOpen(null)} onVoice={(id) => setVoiceNote(id)} />}
        {voiceNote && <VoiceNoteSheet key={voiceNote} id={voiceNote} onClose={() => setVoiceNote(null)} />}
        {privateOpen && <PrivateNotesPage onClose={() => setPrivateOpen(false)} onOpen={(path) => (setPrivateOpen(false), setQuickNote({ path }))} />}
        {quickNote && (
          <OnTop key={quickNote.path ?? 'new'}>
            <QuickNote path={quickNote.path} onClose={() => setQuickNote(null)} onAll={() => (setQuickNote(null), setPrivateOpen(true))} />
          </OnTop>
        )}
        {adding && (
          <OnTop>
            <CaptureSheet onClose={() => setAdding(null)} today={tab === 'today' && !adding.slot} slot={adding.slot} startVoice={adding.voice} project={project ?? undefined} />
          </OnTop>
        )}
        {project && <ProjectPage project={project} onClose={() => setProject(null)} />}
        {note && <NoteEditor key={note} path={note} onClose={() => setNote(null)} />}
        {task && <TaskSheet key={task.id} initial={task} onClose={() => setTask(null)} />}
        {delegating && <DelegateDialog task={delegating.t} step={delegating.step} onClose={() => setDelegating(null)} />}
        {sharing && <ShareDialog task={sharing} onClose={() => setSharing(null)} />}
        {focus && <FocusOverlay onClose={() => setFocus(false)} />}
        {zenOn && !zenDismissed && (
          <ZenOverlay
            task={zenTask}
            onExit={() => setZenDismissed(true)}
            onClear={() => {
              setZenDismissed(true);
              setTab('review');
              window.dispatchEvent(new CustomEvent('open-review'));
            }}
          />
        )}
        {rollover && <RolloverSheet paths={rollover} onClose={() => setRollover(null)} />}
        {showSettings && <SettingsPage rt={rt} initialGroup={settingsGroup} onClose={() => (setShowSettings(false), setSettingsGroup(undefined))} />}
        {importing && <ImportSheet key={importing.name + importing.rows.length} name={importing.name} rows={importing.rows} onClose={() => setImporting(null)} />}
        {historyOpen && <UndoHistorySheet onClose={() => setHistoryOpen(false)} />}
        {find !== null && (
          <QuickFind
            initial={find}
            onClose={() => setFind(null)}
            onTab={(t) => setTab(t)}
            onSettings={(g) => (setSettingsGroup(g), setShowSettings(true))}
          />
        )}
        {tour && <Tour onClose={() => (setTour(false), void settings.update({ tourDone: true }))} onAdd={() => setAdding({})} onTab={setTab} />}
      </div>
    </Ctx.Provider>
  );
}
