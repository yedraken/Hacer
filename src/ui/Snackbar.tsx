import { useEffect, useRef, useState } from 'react';
import { SNACKBAR_MS } from '../config';
import { onSnackbar, type SnackbarEvent } from '../app/events';

export function Snackbar() {
  const [ev, setEv] = useState<SnackbarEvent | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () =>
      onSnackbar((e) => {
        setEv((cur) => (cur && e.key && cur.key === e.key ? { ...e } : e));
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setEv(null), SNACKBAR_MS);
      }),
    [],
  );
  if (!ev) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-[calc(3.75rem+env(safe-area-inset-top))] z-50 flex justify-center px-3 md:bottom-6 md:top-auto md:px-4">
      <div role="status" aria-live="polite" data-testid="snackbar" className="pointer-events-auto flex min-h-12 w-fit max-w-full items-center md:max-w-md gap-3 rounded-lg bg-ink px-4 text-[15px] text-paper shadow-lg">
        <span className="min-w-0 flex-1 truncate py-2">{ev.message}</span>
        {ev.action && (
          <button
            type="button"
            className="-mr-2 min-h-12 shrink-0 px-2 font-hand text-[22px] font-bold text-hl"
            onClick={() => {
              ev.action!.run();
              setEv(null);
            }}
          >
            {ev.action.label}
          </button>
        )}
      </div>
    </div>
  );
}
