// The app shell (§6.2): Today · Inbox · Calendar · Projects · Review. Phone: bottom navigation and a
// round + button; desktop: the same tabs as a sidebar. Settings is a gear in the top bar.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { keyVault } from '../ai/keyVault';
import { initAndroid, initTauriMain, oneThing, type CaptureRequest } from '../app/nativeBridge';
import { settings } from '../app/settings';
import { logsFromFiles, metasFromFiles, tasksFromFiles } from '../app/taskService';
import { lockedTasks, overdueCount, zenShouldBeOn, type Task } from '../core';
import { localDb } from '../storage/db';
import type { LocalFile } from '../storage/repo';
import { initBackButton, pushBack } from './backStack';
import { CalendarView } from './CalendarView';
import { CaptureScreen } from './CaptureScreen';
import { CaptureSheet } from './CaptureSheet';
import { Ctx, type AppCtx } from './ctx';
import { FocusOverlay, ZenOverlay } from './FocusMode';
import { useCaptures, useConfiguredProviders, useMediaQuery, useRuntime, useSettings, useSyncStatus, useTheme } from './hooks';
import { BarChart3, CalendarDays, Cloud, CloudOff, Ear, FolderKanban, ICON, Inbox, Loader2, Lock, Plus, Settings, Sun } from './icons';
import { InboxView } from './InboxView';
import { NoteEditor } from './NoteEditor';
import { ProjectPage, ProjectsView } from './ProjectsView';
import { ReviewView } from './ReviewView';
import { SettingsPage } from './SettingsPage';
import { DelegateDialog, ShareDialog } from './share';
import { Snackbar } from './Snackbar';
import { TaskSheet } from './TaskSheet';
import { TodayView } from './TodayView';
import { Tour } from './Tour';
import { useWake } from './useWake';

const PAPER = { ruled: 'paper', dotted: 'paper-dotted', plain: 'paper-plain' } as const;
type Tab = 'today' | 'inbox' | 'calendar' | 'projects' | 'review';
const TABS: [Tab, string, typeof Sun][] = [
  ['today', 'Today', Sun],
  ['inbox', 'Inbox', Inbox],
  ['calendar', 'Calendar', CalendarDays],
  ['projects', 'Projects', FolderKanban],
  ['review', 'Review', BarChart3],
];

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
  const captures = useCaptures();
  const configured = useConfiguredProviders();
  const wide = useMediaQuery('(min-width: 768px)');
  const [tab, setTab] = useState<Tab>('today');
  const [task, setTask] = useState<Task | null>(null);
  const [project, setProject] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [delegating, setDelegating] = useState<{ t: Task; step?: number } | null>(null);
  const [sharing, setSharing] = useState<Task | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [adding, setAdding] = useState<null | { voice?: boolean }>(null);
  const [focus, setFocus] = useState(false);
  const [capture, setCapture] = useState<CaptureRequest | null>(null);
  const [zenOn, setZenOn] = useState(false);
  const [zenDismissed, setZenDismissed] = useState(false);
  const [zenTask, setZenTask] = useState<Task | null>(null);
  const [tour, setTour] = useState(false);
  useTheme(s.theme);
  const hearing = useWake(rt, s.wake);
  const tabRef = useRef(tab);
  tabRef.current = tab;

  const tasks = useMemo(() => (files ? tasksFromFiles(files) : []), [files]);
  const metas = useMemo(() => (files ? metasFromFiles(files) : {}), [files]);
  const logs = useMemo(() => (files ? logsFromFiles(files) : new Map()), [files]);
  const locked = useMemo(() => lockedTasks(tasks, metas), [tasks, metas]);
  const hasAi = !!s.ai.triageProvider && configured.includes(s.ai.triageProvider) && keyVault.has(s.ai.triageProvider) && s.sorting !== 'offline-only';

  const openTask = useCallback((t: Task | string) => setTask(typeof t === 'string' ? (tasks.find((x) => x.path === t || x.id === t) ?? null) : t), [tasks]);

  useEffect(() => {
    if (!rt) return;
    void initTauriMain(rt);
    void initAndroid(rt, setCapture);
    void initBackButton(() => {
      if (tabRef.current !== 'today') {
        setTab('today');
        return true;
      }
      return false;
    });
    const on = (name: string, fn: (e: Event) => void) => {
      window.addEventListener(name, fn);
      return () => window.removeEventListener(name, fn);
    };
    const offs = [
      on('open-settings', () => setShowSettings(true)),
      on('open-focus', () => setFocus(true)),
      on('open-task', (e) => {
        const p = (e as CustomEvent<string>).detail;
        void rt.service.get(p).then((t) => t && setTask(t));
      }),
      on('start-tour', () => setTour(true)),
      on('keydown', (e) => {
        const k = e as KeyboardEvent;
        if (k.key === 'n' && !(k.target as HTMLElement).closest('input,textarea,select') && !k.metaKey && !k.ctrlKey) {
          k.preventDefault();
          setAdding({});
        }
      }),
    ];
    if (!settings.get().tourDone) setTour(true);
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
    hasAi,
    openTask,
    delegate: (t, step) => setDelegating({ t, step }),
    share: setSharing,
    openProject: setProject,
    openNote: setNote,
  };
  const syncLabel = { off: 'Not syncing', syncing: 'Syncing', idle: 'Synced', offline: 'Offline', error: 'Sync problem', locked: 'Sync paused: enter your passphrase' }[sync];
  const title = TABS.find((x) => x[0] === tab)![1];

  const nav = (
    <nav aria-label="Main" className={wide ? 'flex flex-col gap-1' : 'grid grid-cols-5'}>
      {TABS.map(([id, label, Icon]) => (
        <button
          key={id}
          type="button"
          aria-current={tab === id ? 'page' : undefined}
          data-testid={`tab-${id}`}
          onClick={() => setTab(id)}
          className={wide ? `flex min-h-12 items-center gap-3 rounded-lg px-3 text-[15px] ${tab === id ? 'bg-paper-2 font-semibold text-ink' : 'text-ink-soft hover:bg-paper-2'}` : `flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] ${tab === id ? 'font-semibold text-ink' : 'text-pencil'}`}
        >
          <Icon {...ICON} size={wide ? 20 : 22} />
          {label}
        </button>
      ))}
    </nav>
  );

  return (
    <Ctx.Provider value={ctx}>
      <div className={`${PAPER[s.paper]} min-h-dvh text-ink`} data-paper={s.paper}>
        <div className={wide ? 'mx-auto grid max-w-5xl grid-cols-[13rem_1fr] gap-6 px-4' : ''}>
          {wide && (
            <aside className="sticky top-0 flex h-dvh flex-col gap-4 py-4">
              <p className="px-3 font-hand text-[34px] font-bold leading-none text-ink">Hacer</p>
              <button type="button" className="flex min-h-12 items-center gap-2 rounded-lg bg-ink px-3 text-[15px] font-medium text-paper" onClick={() => setAdding({})} data-testid="add-task">
                <Plus {...ICON} /> New task <span className="ml-auto text-[12px] opacity-70">N</span>
              </button>
              {nav}
            </aside>
          )}
          <div className="min-w-0">
            <header className="sticky top-0 z-20 flex min-h-14 items-center gap-1 border-b border-rule bg-paper/95 px-3 backdrop-blur md:px-0" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
              <h1 className="min-w-0 flex-1 truncate text-[22px] font-semibold text-ink">{wide ? title : tab === 'today' ? <span className="font-hand text-[30px] font-bold">Hacer</span> : title}</h1>
              {s.wake.enabled && (
                <span className={`grid size-12 place-items-center ${hearing ? 'text-pen-red' : 'text-pencil'}`} title={`Listening for “${s.wake.phrase}”`} aria-label={`Listening for “${s.wake.phrase}”`}>
                  <Ear {...ICON} />
                </span>
              )}
              {sync !== 'off' && (
                <button type="button" onClick={() => setShowSettings(true)} data-testid="sync-status" className={`grid size-12 place-items-center rounded-full ${sync === 'locked' || sync === 'error' ? 'text-pen-red' : 'text-pencil'}`} title={syncLabel} aria-label={syncLabel}>
                  {sync === 'syncing' ? <Loader2 {...ICON} className="animate-spin" /> : sync === 'idle' ? <Cloud {...ICON} /> : sync === 'locked' ? <Lock {...ICON} /> : <CloudOff {...ICON} />}
                </button>
              )}
              <button type="button" aria-label="Settings" data-testid="open-settings" className="grid size-12 place-items-center rounded-full text-ink hover:bg-paper-2" onClick={() => setShowSettings(true)}>
                <Settings {...ICON} />
              </button>
            </header>
            <main className="px-3 pb-36 pt-3 md:px-0 md:pb-16">
              {tab === 'today' ? <TodayView /> : tab === 'inbox' ? <InboxView /> : tab === 'calendar' ? <CalendarView /> : tab === 'projects' ? <ProjectsView /> : <ReviewView />}
            </main>
          </div>
        </div>
        {!wide && (
          <>
            <button
              type="button"
              aria-label="New task (hold to talk)"
              data-testid="add-task"
              className="fixed right-4 z-30 grid size-16 place-items-center rounded-full bg-ink text-paper shadow-lg active:scale-95"
              style={{ bottom: 'calc(4.5rem + env(safe-area-inset-bottom))' }}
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
            <div className="fixed inset-x-0 bottom-0 z-30 border-t border-rule bg-paper/95 backdrop-blur" style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>
              {nav}
            </div>
          </>
        )}
        <Snackbar />
        {adding && <CaptureSheet onClose={() => setAdding(null)} today={tab === 'today'} startVoice={adding.voice} project={project ?? undefined} />}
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
        {showSettings && <SettingsPage rt={rt} onClose={() => setShowSettings(false)} />}
        {tour && <Tour onClose={() => (setTour(false), void settings.update({ tourDone: true }))} onAdd={() => setAdding({})} onTab={setTab} />}
      </div>
    </Ctx.Provider>
  );
}
