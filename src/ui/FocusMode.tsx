// Focus Mode (A11): the briefing, one Deep Work card with Start, three Quick Wins to tick off, and up to
// three decay cards (A15). Plus the 25-minute focus timer (§5.3) and Zen mode (A17).
import { useEffect, useMemo, useRef, useState } from 'react';
import { decayLine, morningBriefing, type Briefing } from '../app/digest';
import { decayStage, isDeepWork, isQuickWin, lastTouched, planToday, type Task } from '../core';
import { useApp } from './ctx';
import { Checkbox } from './Checkbox';
import { Pause, Play, ICON, X } from './icons';
import { btn, ghost, h2, note } from './kit';
import { pushBack } from './backStack';
import { useHabits } from './Habits';
import { speak } from './round3';
import { habitNudge } from '../app/digest';

function Overlay({ children, onClose, label, testId, locked }: { children: React.ReactNode; onClose: () => void; label: string; testId: string; locked?: boolean }) {
  // S24 focus lock: the back button does nothing; Done or Interrupt are the only ways out.
  useEffect(() => pushBack(locked ? () => {} : onClose), [onClose, locked]);
  return (
    <div role="dialog" aria-modal="true" aria-label={label} data-testid={testId} className="fixed inset-0 z-50 overflow-y-auto bg-paper" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
      <div className="mx-auto flex max-w-xl flex-col gap-4 px-5 pb-16 pt-3">
        <div className="flex min-h-12 justify-end">
          {!locked && (
            <button type="button" aria-label="Close" className="grid size-12 place-items-center rounded-full hover:bg-paper-2" onClick={onClose}>
              <X {...ICON} />
            </button>
          )}
        </div>
        {children}
      </div>
    </div>
  );
}

/** 25 minutes on one task; time spent is logged so Review can compare estimates with reality. */
export function FocusTimer({ task, onClose }: { task: Task; onClose: () => void }) {
  const { rt } = useApp();
  const [left, setLeft] = useState(25 * 60);
  const [running, setRunning] = useState(true);
  const started = useRef(Date.now());
  const spent = useRef(0);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => setLeft((x) => Math.max(0, x - 1)), 1000);
    return () => clearInterval(t);
  }, [running]);
  useEffect(() => {
    if (left !== 0) return;
    if (navigator.vibrate) navigator.vibrate([300, 100, 300]);
    chime();
  }, [left]);
  useEffect(() => {
    // Windows: full screen while focusing.
    let win: { setFullscreen(v: boolean): Promise<void> } | null = null;
    void import('../adapters/platform').then(async ({ platform }) => {
      if (platform !== 'tauri') return;
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      win = getCurrentWindow() as unknown as { setFullscreen(v: boolean): Promise<void> };
      await win.setFullscreen(true).catch(() => {});
    });
    return () => void win?.setFullscreen(false).catch(() => {});
  }, []);
  const interrupt = async () => {
    const why = prompt('What pulled you away? (optional)') ?? '';
    await rt.service.appendHistory(task.id, { t: Date.now(), type: 'focus', minutes: Math.max(1, Math.round((spent.current + (running ? (Date.now() - started.current) / 60_000 : 0)))), note: why ? `Interrupted: ${why}` : 'Interrupted' });
    onClose();
  };
  const stop = async (done: boolean) => {
    spent.current += running ? (Date.now() - started.current) / 60_000 : 0;
    const minutes = Math.max(1, Math.round(spent.current));
    await rt.service.appendHistory(task.id, { t: Date.now(), type: 'focus', minutes });
    if (done) await rt.service.setStatus(task.path, 'done');
    onClose();
  };
  return (
    <Overlay onClose={() => void stop(false)} label="Focus timer" testId="focus-timer" locked>
      <p className={note}>Focus</p>
      <h2 className="text-[28px] font-semibold leading-tight text-ink">{task.title}</h2>
      <p className="text-center text-[64px] font-semibold tabular-nums text-ink" aria-live="off">
        {String(Math.floor(left / 60)).padStart(2, '0')}:{String(left % 60).padStart(2, '0')}
      </p>
      <div className="flex justify-center gap-2">
        <button
          type="button"
          className={ghost}
          aria-label={running ? 'Pause' : 'Resume'}
          onClick={() => {
            if (running) spent.current += (Date.now() - started.current) / 60_000;
            else started.current = Date.now();
            setRunning(!running);
          }}
        >
          {running ? <Pause {...ICON} /> : <Play {...ICON} />}
        </button>
        <button type="button" className={btn} onClick={() => void stop(true)}>
          Done
        </button>
        <button type="button" className={ghost} onClick={() => void interrupt()}>
          Interrupt
        </button>
      </div>
    </Overlay>
  );
}

/** A short two-note chime (no sound file needed). */
function chime() {
  try {
    const ctx = new AudioContext();
    [660, 880].forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, ctx.currentTime + i * 0.35);
      g.gain.exponentialRampToValueAtTime(0.3, ctx.currentTime + i * 0.35 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + i * 0.35 + 0.6);
      o.connect(g).connect(ctx.destination);
      o.start(ctx.currentTime + i * 0.35);
      o.stop(ctx.currentTime + i * 0.35 + 0.7);
    });
  } catch {
    /* no audio */
  }
}

function Markdownish({ text }: { text: string }) {
  return (
    <div className="flex flex-col gap-2 text-[17px] leading-relaxed text-ink">
      {text.split(/\n{1,2}/).filter(Boolean).map((line, i) => (
        <p key={i}>
          {line.split(/(\*\*[^*]+\*\*)/).map((part, j) => (part.startsWith('**') ? <b key={j}>{part.slice(2, -2)}</b> : <span key={j}>{part.replace(/^[-*]\s+/, '• ')}</span>))}
        </p>
      ))}
    </div>
  );
}

function DecayCard({ task, days }: { task: Task; days: number }) {
  const { rt } = useApp();
  const [line, setLine] = useState(`You’ve been ignoring ‘${task.title}’ for ${days} days.`);
  const [dx, setDx] = useState(0);
  const [timer, setTimer] = useState(false);
  const start = useRef<number | null>(null);
  useEffect(() => void decayLine(task, days).then(setLine), [task, days]);
  return (
    <div
      className="relative touch-pan-y rounded-lg border border-rule bg-card p-4"
      style={{ transform: dx ? `translateX(${dx}px)` : undefined }}
      data-testid="decay-card"
      onPointerDown={(e) => (start.current = e.clientX)}
      onPointerMove={(e) => start.current !== null && setDx(e.clientX - start.current)}
      onPointerUp={() => {
        if (dx > 90) setTimer(true);
        else if (dx < -90) void rt.service.remove(task.path); // D11: to the bin, restorable
        else if (Math.abs(dx) < 8) void rt.service.breakdown(task.path);
        start.current = null;
        setDx(0);
      }}
    >
      <p className="text-[16px] text-ink">{line}</p>
      <p className={`${note} mt-1`}>Swipe right: do it now · left: bin · tap: break it down</p>
      <div className="mt-2 flex gap-1">
        <button type="button" className="min-h-11 rounded-md bg-ink px-3 text-[14px] text-paper" onClick={(e) => (e.stopPropagation(), setTimer(true))}>
          Do it now
        </button>
        <button type="button" className="min-h-11 rounded-md px-3 text-[14px] text-ink hover:bg-paper-2" onClick={(e) => (e.stopPropagation(), void rt.service.breakdown(task.path))}>
          Break it down
        </button>
        <button type="button" className="min-h-11 rounded-md px-3 text-[14px] text-pen-red hover:bg-paper-2" onClick={(e) => (e.stopPropagation(), void rt.service.remove(task.path))}>
          Bin it
        </button>
      </div>
      {timer && <FocusTimer task={task} onClose={() => setTimer(false)} />}
    </div>
  );
}

export function FocusOverlay({ onClose }: { onClose: () => void }) {
  const { tasks, locked, s, logs } = useApp();
  const [brief, setBrief] = useState<Briefing | null>(null);
  const [timer, setTimer] = useState<Task | null>(null);
  const { rt } = useApp();
  useEffect(() => void morningBriefing(tasks).then(setBrief), [tasks]);
  const { habits, logs: hlogs } = useHabits();
  const [nudge, setNudge] = useState('');
  useEffect(() => void habitNudge(habits, hlogs).then(setNudge), [habits, hlogs]);
  const plan = useMemo(() => planToday({ tasks, locked, limit: Math.max(5, s.focusLimit) }), [tasks, locked, s.focusLimit]);
  const pool = [...plan.fixed, ...plan.due, ...plan.loose, ...plan.suggested];
  const deep = pool.find(isDeepWork) ?? pool.find((t) => t.estimated_minutes >= 30);
  const quick = pool.filter(isQuickWin).slice(0, 3);
  const decayed = tasks
    .map((t) => ({ t, d: decayStage(t, lastTouched(logs.get(t.id) ?? []), new Date(), { locked: locked.has(t.path) }) }))
    .filter((x) => x.d >= 7)
    .slice(0, 3);
  return (
    <Overlay onClose={onClose} label="Focus mode" testId="focus-overlay">
      <h2 className={h2}>Your briefing</h2>
      {brief ? <Markdownish text={brief.text} /> : <p className={note}>Writing your briefing…</p>}
      {nudge && <p className="rounded-lg bg-paper-2 p-3 text-[15px] text-ink">{nudge}</p>}
      {brief && (
        <button type="button" className={`${ghost} self-start border border-rule`} onClick={() => speak(`${brief.text}\n${nudge}`)}>
          🔊 Read it to me
        </button>
      )}
      {deep && (
        <div className="rounded-xl border-2 border-ink bg-card p-4">
          <p className={note}>Deep Work</p>
          <p className="text-[22px] font-semibold text-ink">{deep.title}</p>
          <p className={note}>{deep.estimated_minutes} min</p>
          <button type="button" className={`${btn} mt-2`} onClick={() => setTimer(deep)}>
            Start
          </button>
        </div>
      )}
      {quick.length > 0 && (
        <div>
          <p className={`${note} mb-1`}>Quick Wins</p>
          <ul className="flex flex-col">
            {quick.map((t) => (
              <li key={t.path} className="flex items-center gap-1">
                <Checkbox checked={false} accent onToggle={() => void rt.service.setStatus(t.path, 'done')} label={`Complete ${t.title}`} />
                <span className="text-[16px] text-ink">{t.title}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {decayed.map(({ t, d }) => (
        <DecayCard key={t.path} task={t} days={d} />
      ))}
      <button type="button" className={ghost} onClick={onClose}>
        Close
      </button>
      {timer && <FocusTimer task={timer} onClose={() => setTimer(null)} />}
    </Overlay>
  );
}

/** A17: one task, everything else greyed and hidden, never a trap. */
export function ZenOverlay({ task, onExit, onClear }: { task: Task | null; onExit: () => void; onClear: () => void }) {
  const { rt } = useApp();
  useEffect(() => {
    document.documentElement.classList.add('zen');
    return () => document.documentElement.classList.remove('zen');
  }, []);
  return (
    <Overlay onClose={onExit} label="Zen mode" testId="zen-mode">
      <p className="text-[18px] text-ink-soft">Things are piling up. Let’s just focus on this one thing right now.</p>
      {task ? (
        <div className="rounded-xl border border-rule bg-card p-5">
          <p className="text-[24px] font-semibold text-ink">{task.title}</p>
          <div className="mt-3 flex gap-2">
            <button type="button" className={btn} onClick={() => void rt.service.setStatus(task.path, 'done')}>
              Done
            </button>
            <button type="button" className={ghost} onClick={() => void rt.service.skipToday(task.path)}>
              Skip
            </button>
          </div>
        </div>
      ) : (
        <p className={note}>Nothing to pick right now.</p>
      )}
      <div className="flex flex-wrap gap-3">
        <button type="button" className="min-h-12 text-[14px] text-ink-soft underline" onClick={onExit} data-testid="zen-exit">
          Show everything
        </button>
        <button type="button" className="min-h-12 text-[14px] text-ink-soft underline" onClick={onClear}>
          Clear the backlog
        </button>
      </div>
    </Overlay>
  );
}
