// Shared building blocks: one set of sizes and colours for every screen (48px touch targets, Inter 16px body).
import { useEffect, useRef, type ReactNode } from 'react';
import { pushBack } from './backStack';
import { ChevronLeft, ICON, X } from './icons';

export const h2 = 'text-[20px] font-semibold leading-tight text-ink';
export const h3 = 'text-[17px] font-semibold leading-tight text-ink';
export const note = 'text-[14px] leading-relaxed text-ink-soft';
export const input = 'min-h-12 w-full rounded-lg border border-rule bg-card px-3 text-[16px] text-ink placeholder:text-pencil focus:border-ink focus:outline-none';
export const btn = 'min-h-12 rounded-lg bg-ink px-4 text-[15px] font-medium text-paper disabled:opacity-40';
export const ghost = 'min-h-12 rounded-lg px-3 text-[15px] text-ink hover:bg-paper-2 disabled:opacity-40';
export const section = 'flex flex-col gap-3 border-t border-rule pt-5';
export const chip = (on: boolean) => `min-h-10 rounded-full border px-3 text-[14px] ${on ? 'border-ink bg-ink text-paper' : 'border-rule bg-card text-ink-soft hover:border-ink'}`;

export function Toggle({ on, onChange, label, hint }: { on: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="flex min-h-12 cursor-pointer items-center justify-between gap-4 text-[16px] text-ink">
      <span>
        {label}
        {hint && <span className={`block ${note}`}>{hint}</span>}
      </span>
      <input type="checkbox" role="switch" className="size-6 shrink-0 accent-[var(--ink)]" checked={on} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

export function Segmented<T extends string | number>({ value, options, onChange, label }: { value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={String(v)} type="button" role="radio" aria-checked={value === v} onClick={() => onChange(v)} className={`min-h-12 rounded-full px-4 text-[15px] ${value === v ? 'bg-ink text-paper' : 'text-ink-soft hover:bg-paper-2'}`}>
          {text}
        </button>
      ))}
    </div>
  );
}

/**
 * Full-screen page on phones, centred panel on desktop. A sticky top bar with ← back and ✕ is always
 * visible (§6.3); Android back and Esc close it.
 */
export function Sheet({ title, onClose, onBack, children, testId, actions, wide }: { title: ReactNode; onClose: () => void; onBack?: () => void; children: ReactNode; testId?: string; actions?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  close.current = onBack ?? onClose;
  useEffect(() => {
    ref.current?.showModal();
    return pushBack(() => close.current());
  }, []);
  return (
    <dialog
      ref={ref}
      data-testid={testId}
      onCancel={(e) => {
        e.preventDefault();
        close.current();
      }}
      className={`m-0 h-dvh max-h-none w-full max-w-none bg-paper p-0 text-left text-ink backdrop:bg-black/40 md:m-auto md:h-auto md:max-h-[90dvh] md:rounded-2xl md:border md:border-rule md:shadow-2xl ${wide ? 'md:w-[min(56rem,96vw)]' : 'md:w-[min(40rem,94vw)]'}`}
    >
      <div className="flex h-full max-h-[inherit] flex-col">
        <header className="sticky top-0 z-10 flex min-h-14 items-center gap-1 border-b border-rule bg-paper/95 px-1 backdrop-blur" style={{ paddingTop: 'env(safe-area-inset-top)' }}>
          {onBack ? (
            <button type="button" aria-label="Back" className="grid size-12 place-items-center rounded-full hover:bg-paper-2" onClick={onBack}>
              <ChevronLeft {...ICON} />
            </button>
          ) : (
            <span className="w-3" />
          )}
          <h2 className={`${h2} min-w-0 flex-1 truncate`}>{title}</h2>
          {actions}
          <button type="button" aria-label="Close" data-testid="sheet-close" className="grid size-12 place-items-center rounded-full hover:bg-paper-2" onClick={onClose}>
            <X {...ICON} />
          </button>
        </header>
        <div className="flex-1 overflow-y-auto px-4 pb-10 pt-4" style={{ paddingBottom: 'max(2.5rem, env(safe-area-inset-bottom))' }}>
          {children}
        </div>
      </div>
    </dialog>
  );
}

/** Small progress ring (§8.2). */
export function Ring({ value, size = 36, label }: { value: number; size?: number; label?: string }) {
  const r = size / 2 - 3;
  const c = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label ?? `${Math.round(value * 100)}% done`} className="shrink-0">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--rule)" strokeWidth="4" />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--ink)" strokeWidth="4" strokeLinecap="round" strokeDasharray={`${c * Math.min(1, value)} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
    </svg>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="flex min-h-24 items-center justify-center px-6 text-center font-hand text-[22px] text-pencil">{children}</p>;
}

export function SectionTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="mt-4 flex min-h-10 items-center justify-between">
      <h3 className="text-[13px] font-semibold uppercase tracking-wide text-pencil">{children}</h3>
      {right}
    </div>
  );
}
