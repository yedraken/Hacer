// Windows nag mode: always on top, loops a soft alarm until Done or Snooze.
import { useEffect, useRef, useState } from 'react';
import { useSettings, useTheme } from './hooks';

export function NagWindow() {
  const s = useSettings();
  useTheme(s.theme);
  const [nag, setNag] = useState<{ path: string; title: string; detail: string }>({ path: '', title: '', detail: '' });
  const ctx = useRef<AudioContext | null>(null);
  const loop = useRef<ReturnType<typeof setInterval> | null>(null);
  const beep = () => {
    try {
      const c = (ctx.current ??= new AudioContext());
      const o = c.createOscillator();
      const g = c.createGain();
      o.frequency.value = 880;
      g.gain.setValueAtTime(0.0001, c.currentTime);
      g.gain.exponentialRampToValueAtTime(0.4, c.currentTime + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.5);
      o.connect(g).connect(c.destination);
      o.start();
      o.stop(c.currentTime + 0.55);
    } catch {
      /* no audio */
    }
  };
  useEffect(() => {
    let off: (() => void) | null = null;
    void (async () => {
      const { listen } = await import('@tauri-apps/api/event');
      const { invoke } = await import('@tauri-apps/api/core');
      off = await listen<{ path: string; title: string; detail: string }>('nag', ({ payload }) => setNag(payload));
      setNag(await invoke('get_nag'));
    })();
    return () => off?.();
  }, []);
  useEffect(() => {
    if (!nag.path) return;
    beep();
    loop.current = setInterval(beep, 1500);
    return () => {
      if (loop.current) clearInterval(loop.current);
    };
  }, [nag.path]);
  const act = async (action: 'done' | 'snooze') => {
    if (loop.current) clearInterval(loop.current);
    const [{ emit }, { invoke }] = await Promise.all([import('@tauri-apps/api/event'), import('@tauri-apps/api/core')]);
    await emit('toast-action', { action, path: nag.path, digest: '' });
    setNag({ path: '', title: '', detail: '' });
    await invoke('hide_nag');
  };
  return (
    <div className="paper flex h-dvh flex-col justify-center gap-3 border-2 border-pen-red px-5">
      <p className="text-[13px] font-semibold uppercase tracking-wide text-pen-red">Must not miss</p>
      <p className="text-[20px] font-semibold text-ink">{nag.title}</p>
      <p className="text-[13px] text-pencil">{nag.detail}</p>
      <div className="flex gap-2">
        <button type="button" className="min-h-11 rounded-lg bg-ink px-4 text-[15px] text-paper" onClick={() => void act('done')}>
          Done
        </button>
        <button type="button" className="min-h-11 rounded-lg px-4 text-[15px] text-ink hover:bg-paper-2" onClick={() => void act('snooze')}>
          Snooze 10 min
        </button>
      </div>
    </div>
  );
}
