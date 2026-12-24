import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
        timer.current = setTimeout(() => setEv(null), e.ask ? SNACKBAR_MS * 3 : SNACKBAR_MS);
      }),
    [],
  );
  // An open page (a modal dialog) covers everything outside it and takes its taps, so the message moves
  // into the top one, and back out when that closes.
  const [host, setHost] = useState<Element | null>(null);
  useEffect(() => {
    if (!ev) return;
    const find = () => setHost([...document.querySelectorAll('dialog[open]')].at(-1) ?? null);
    find();
    const i = setInterval(find, 120);
    return () => clearInterval(i);
  }, [ev]);
  if (!ev) return null;
  const bar = (
    <div className="pointer-events-none fixed inset-x-0 top-[calc(3.75rem+env(safe-area-inset-top))] z-50 flex justify-center px-3 md:bottom-6 md:top-auto md:px-4">
      <div role="status" aria-live="polite" data-testid="snackbar" className="pointer-events-auto w-fit max-w-full rounded-lg bg-ink px-4 text-[15px] text-paper shadow-lg md:max-w-md">
        <div className="flex min-h-12 items-center gap-3">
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
        {ev.ask && (
          <div className="border-t border-paper/20 pb-2 pt-1.5" data-testid="snackbar-ask">
            <p className="text-[13px] opacity-80">{ev.ask.question}</p>
            <div className="-mx-1 flex flex-wrap">
              {ev.ask.options.map((o) => (
                <button
                  key={o.label}
                  type="button"
                  className="min-h-11 rounded-full px-3 text-[14px] font-medium hover:bg-paper/15"
                  onClick={() => {
                    o.run();
                    setEv(null);
                  }}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
  return host?.isConnected ? createPortal(bar, host) : bar;
}
