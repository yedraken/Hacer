import { useEffect, useMemo, useState } from 'react';
import { keyVault } from '../ai/keyVault';
import { setSandbox } from '../app/sandbox';
import { initAndroid, initTauriMain, type CaptureRequest } from '../app/nativeBridge';
import { settings } from '../app/settings';
import { DEFAULT_META, INBOX, cleanProject, lockedTasks, projectsOf, type Task } from '../core';
import { localDb, sandbox } from '../storage/db';
import { BoardView } from './BoardView';
import { CalendarView } from './CalendarView';
import { CaptureScreen } from './CaptureScreen';
import { Header } from './Header';
import { useCaptures, useConfiguredProviders, useMediaQuery, useMinuteTick, useRemoteFolders, useRuntime, useSettings, useSyncStatus, useTheme, useWorkspace } from './hooks';
import { FlaskConical, ICON } from './icons';
import { InputBar } from './InputBar';
import { ListView } from './ListView';
import { FlowToggle, ProjectBar, ViewTabs, type ViewName } from './Nav';
import { SettingsPanel } from './SettingsPanel';
import { Snackbar } from './Snackbar';
import { TaskSheet } from './TaskSheet';
import { TodayView } from './TodayView';
import { useWake } from './useWake';

const PAPER = { ruled: 'paper paper-margin', dotted: 'paper-dotted', plain: 'paper-plain' } as const;

export function App() {
  const rt = useRuntime();
  const { tasks, metas } = useWorkspace();
  const captures = useCaptures();
  const s = useSettings();
  const sync = useSyncStatus();
  const remote = useRemoteFolders();
  const configured = useConfiguredProviders();
  const wide = useMediaQuery('(min-width: 768px)');
  useMinuteTick(); // keeps "added 5 min ago" and due labels fresh
  const [view, setView] = useState<ViewName>('list');
  const [project, setProject] = useState<string>(INBOX);
  const [localFolders, setLocalFolders] = useState<string[]>([]);
  const [open, setOpen] = useState<Task | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [capture, setCapture] = useState<CaptureRequest | null>(null);
  useTheme(s.theme);
  const hearing = useWake(rt, s.wake);

  useEffect(() => void localDb.kv.get<string[]>('localFolders').then((f) => f && setLocalFolders(f)), []);
  useEffect(() => {
    if (!rt) return;
    void initTauriMain(rt);
    void initAndroid(rt, setCapture);
    const openSettings = () => setShowSettings(true);
    window.addEventListener('open-settings', openSettings);
    return () => window.removeEventListener('open-settings', openSettings);
  }, [rt]);

  const all = tasks ?? [];
  const projects = useMemo(() => projectsOf(all, [...remote, ...localFolders]), [all, remote, localFolders]);
  const locked = useMemo(() => lockedTasks(all, metas), [all, metas]);
  const shown = useMemo(() => all.filter((t) => project === 'All' || t.project === project), [all, project]);
  const meta = project !== 'All' ? (metas[project] ?? DEFAULT_META) : null;
  const hasAi = !!s.ai.triageProvider && configured.includes(s.ai.triageProvider) && keyVault.has(s.ai.triageProvider);

  if (capture && rt) return <CaptureScreen request={capture} rt={rt} onDone={() => setCapture(null)} />;

  const createProject = async (name: string) => {
    const p = cleanProject(name);
    const next = [...new Set([...localFolders, p])];
    setLocalFolders(next);
    await localDb.kv.set('localFolders', next);
    if (rt && !sandbox && (await rt.cloud.isConnected())) void rt.cloud.createFolder(`/${p}`).catch(() => {});
    setProject(p);
  };

  const input = <InputBar service={rt?.service ?? null} project={project === 'All' ? INBOX : project} autoFocus={wide} />;

  return (
    <div className={`${PAPER[s.paper]} min-h-dvh text-ink`} data-paper={s.paper}>
      {sandbox && (
        <div data-testid="sandbox-banner" className="flex min-h-12 items-center justify-center gap-2 bg-ink px-4 text-[14px] text-paper">
          <FlaskConical {...ICON} size={16} /> Sandbox: practice tasks, nothing syncs.
          <button type="button" className="min-h-12 px-2 font-semibold underline" onClick={() => setSandbox(false)}>
            Leave
          </button>
        </div>
      )}
      <div className={`mx-auto max-w-3xl px-4 pb-32 md:pb-12 ${s.paper === 'ruled' ? 'md:pl-20' : ''}`}>
        <Header sync={sync} theme={s.theme} onTheme={(t) => void settings.update({ theme: t })} onSettings={() => setShowSettings(true)} wake={{ on: s.wake.enabled, phrase: s.wake.phrase, hearing }} />
        {wide && <div className="mb-2">{input}</div>}
        <ProjectBar projects={projects} current={project} onChange={setProject} onCreate={(n) => void createProject(n)} />
        <div className="mb-2 mt-1 flex flex-wrap items-center justify-between gap-x-4">
          <ViewTabs view={view} onChange={setView} />
          {meta && view === 'list' && rt && <FlowToggle flow={meta.flow} onChange={(f) => void rt.service.setProjectFlow(project, f)} />}
        </div>
        <main>
          {!tasks || !rt ? (
            <p className="flex h-12 items-center text-pencil">Opening your notebook…</p>
          ) : view === 'today' ? (
            <TodayView tasks={all} locked={locked} service={rt.service} focusLimit={s.focusLimit} pomodoro={s.pomodoro} onOpen={setOpen} />
          ) : view === 'list' ? (
            <ListView
              tasks={shown}
              captures={captures}
              service={rt.service}
              hasAi={hasAi}
              onOpen={setOpen}
              locked={locked}
              showCreated={s.showCreatedAgo}
              sequence={meta?.flow === 'sequential' ? { project, meta } : undefined}
            />
          ) : view === 'board' ? (
            <BoardView tasks={shown} service={rt.service} onOpen={setOpen} />
          ) : (
            <CalendarView tasks={shown} onOpen={setOpen} />
          )}
        </main>
      </div>
      {!wide && (
        <div className="fixed inset-x-0 bottom-0 z-30 border-t border-rule bg-paper/95 px-4 pt-2 backdrop-blur" style={{ paddingBottom: 'max(0.5rem, env(safe-area-inset-bottom))' }}>
          {input}
        </div>
      )}
      <Snackbar />
      {open && rt && <TaskSheet key={open.path} initial={open} service={rt.service} projects={projects} hasAi={hasAi} locked={locked.has(open.path)} onClose={() => setOpen(null)} />}
      {showSettings && rt && <SettingsPanel rt={rt} onClose={() => setShowSettings(false)} />}
    </div>
  );
}
