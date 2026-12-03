// Windows "The One Thing" mini-window (A12.3): always on top, the task, Done and Skip.
// The main window owns the data; this window shows what it publishes and sends button presses back.
import { useEffect, useState } from 'react';
import { useSettings, useTheme } from './hooks';

export function OneThingWindow() {
  const s = useSettings();
  useTheme(s.theme);
  const [one, setOne] = useState<{ path: string; title: string; detail: string }>({ path: '', title: 'Loading…', detail: '' });
  useEffect(() => {
    let off: (() => void) | null = null;
    void (async () => {
      const { listen } = await import('@tauri-apps/api/event');
      const { invoke } = await import('@tauri-apps/api/core');
      off = await listen<{ path: string; title: string; detail: string }>('one-thing', ({ payload }) => setOne(payload));
      const cur = await invoke<{ path: string; title: string; detail: string }>('get_one_thing').catch(() => null);
      if (cur) setOne(cur);
    })();
    return () => off?.();
  }, []);
  const send = async (event: 'one-thing-done' | 'one-thing-skip') => {
    const { emit } = await import('@tauri-apps/api/event');
    await emit(event, { path: one.path });
  };
  return (
    <div data-tauri-drag-region className="paper flex h-dvh items-center gap-2 border border-ink px-3">
      <div data-tauri-drag-region className="min-w-0 flex-1">
        <p data-tauri-drag-region className="truncate text-[16px] font-semibold text-ink">{one.title}</p>
        <p data-tauri-drag-region className="truncate text-[12px] text-pencil">{one.detail}</p>
      </div>
      {one.path && (
        <>
          <button type="button" className="min-h-10 rounded-md bg-ink px-3 text-[14px] text-paper" onClick={() => void send('one-thing-done')}>
            Done
          </button>
          <button type="button" className="min-h-10 px-2 text-[14px] text-ink-soft" onClick={() => void send('one-thing-skip')}>
            Skip
          </button>
        </>
      )}
    </div>
  );
}
